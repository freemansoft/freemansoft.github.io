// Compiler for Pololu's Maestro scripting language. No USB or page code here.
//
// Pololu's own compiler (Bytecode.dll in the USB SDK) has no source and the bytecode isn't
// published; docs/maestro-script-bytecode.md describes the encoding, worked out by running
// that DLL on test scripts. tests/script-compiler.test.mjs (run `node --test` from the
// repository root) checks this compiler against the DLL's output in
// tools/bytecode-reference/golden.json: the same bytes, CRC, subroutine addresses and opcodes
// (and so the same subroutine table) for every script the DLL accepts, and an error for every
// script it rejects. Error messages are this compiler's own, always with a line and column.
//
// One known difference: Pololu's compiler turns 0xFFFF into 0 (probably a bug); this one
// rejects it and asks for -1.
//
//   compileScript(source, { mini })
//     -> { mini, bytecode, subroutines, subroutineTable, crc, lines, warnings, program, labels }
//   throws ScriptError { message, line, column } (1-based) on the first error.
//   warnings: [{ message, line, column }] for scripts that compile but can overflow the call
//   stack (see callDepthWarnings).
//   subroutines: [{ name, number, address, opcode, index }], index being where the subroutine
//   starts in program.
//   program and labels: the instruction list the bytes were made from (see compileScript) and
//   each label's index in it, for stack-analyzer.js.
//
// mini is true for the Mini Maestro 12, 18 and 24, false for the Micro Maestro 6.

// Opcodes, from the Opcode enum in Pololu's Bytecode.dll, and checked against Pololu's
// Opcode.cs (the enum's source): the commands are numbered in the order the enum lists them,
// from 0, and the groups below are Opcode.cs's. Opcodes 0x80–0xFF call the first 128
// subroutines (see the subroutine table below).
export const OPCODES = {
  QUIT: 0x00,
  // Literals: LITERAL and LITERAL8 push the next 2 or 1 bytes of bytecode. LITERAL_N and
  // LITERAL8_N take a byte count, then push that many bytes as 16-bit or 8-bit values (so
  // LITERAL_N's count is even).
  LITERAL: 0x01, LITERAL8: 0x02, LITERAL_N: 0x03, LITERAL8_N: 0x04,
  // Control: JUMP takes a 2-byte address from the bytecode; JUMP_Z pops a value and jumps
  // only if it is 0.
  RETURN: 0x05, JUMP: 0x06, JUMP_Z: 0x07,
  // Timing
  DELAY: 0x08, GET_MS: 0x09,
  // Stack
  DEPTH: 0x0a, DROP: 0x0b, DUP: 0x0c, OVER: 0x0d, PICK: 0x0e, SWAP: 0x0f, ROT: 0x10, ROLL: 0x11,
  // Bitwise
  BITWISE_NOT: 0x12, BITWISE_AND: 0x13, BITWISE_OR: 0x14, BITWISE_XOR: 0x15,
  SHIFT_RIGHT: 0x16, SHIFT_LEFT: 0x17,
  // Boolean logic
  LOGICAL_NOT: 0x18, LOGICAL_AND: 0x19, LOGICAL_OR: 0x1a,
  // Math, one argument
  NEGATE: 0x1b,
  // Math, two arguments
  PLUS: 0x1c, MINUS: 0x1d, TIMES: 0x1e, DIVIDE: 0x1f, MOD: 0x20,
  // Mathematical logic
  POSITIVE: 0x21, NEGATIVE: 0x22, NONZERO: 0x23, EQUALS: 0x24, NOT_EQUALS: 0x25,
  MIN: 0x26, MAX: 0x27, LESS_THAN: 0x28, GREATER_THAN: 0x29,
  // Servo settings
  SERVO: 0x2a, SERVO_8BIT: 0x2b, SPEED: 0x2c, ACCELERATION: 0x2d, GET_POSITION: 0x2e,
  GET_MOVING_STATE: 0x2f, LED_ON: 0x30, LED_OFF: 0x31,
  // The rest are not available on the Micro Maestro.
  PWM: 0x32,
  // Higher-level language support
  PEEK: 0x33, POKE: 0x34,
  // Serial
  SERIAL_SEND_BYTE: 0x35,
  // More than 128 subroutines: like JUMP, but first pushes the program counter onto the call
  // stack.
  CALL: 0x36,
};
const { LITERAL, LITERAL8, LITERAL_N, LITERAL8_N, JUMP, JUMP_Z, CALL } = OPCODES;
// Opcodes the compiler emits but a script can't name, and commands only the Minis have.
export const COMPILER_ONLY = new Set(["LITERAL", "LITERAL8", "LITERAL_N", "LITERAL8_N", "JUMP", "JUMP_Z", "CALL"]);
export const MINI_ONLY = new Set(["PWM", "PEEK", "POKE", "SERIAL_SEND_BYTE"]);
const KEYWORDS = ["GOTO", "SUB", "BEGIN", "WHILE", "REPEAT", "IF", "ENDIF", "ELSE"];

// The language's limits, section 6.d of Pololu's user's guide; the one place they're kept (the
// model files in models/ take theirs from here). The stack size also limits how many numbers can be
// in a row (they become one instruction). The Micro's last subroutine opcode, 0xFF, is refused
// by Pololu's compiler, so it takes 127 subroutines although Pololu says 128.
export const SCRIPT_LIMITS = {
  micro: { name: "Micro Maestro", stack: 32, callStack: 10, subroutines: 127 },
  mini: { name: "Mini Maestro", stack: 126, callStack: 126, subroutines: Infinity },
};

// Call-depth warnings. Every jump and call in the language goes to a fixed address, so the code
// a subroutine can run is known exactly: follow fall-through, both ways out of each JUMP_Z, and
// each JUMP, up to RETURN or QUIT, assuming each call returns. The calls on those paths give the
// call graph. Without cycles, its longest chain is an upper bound on how many calls are open at
// once (it may count a chain the data never takes, but never too few). A cycle (a subroutine that
// calls itself, directly, through others, or by jumping back into code that calls it again
// without returning) has no bound that can be worked out without running the script. Either way
// it's a warning: Pololu's compiler accepts these scripts.
function callDepthWarnings(program, labels, subs, limits) {
  const subIndex = new Map([...subs].map(([name, s]) => [name, s.index]));
  const RETURN = OPCODES.RETURN, QUIT = OPCODES.QUIT;

  // The calls reachable from the instruction at start: [{ callee, word }].
  const callsFrom = (start) => {
    const seen = new Set(), calls = new Map(), todo = [start];
    while (todo.length) {
      const i = todo.pop();
      if (i >= program.length || seen.has(i)) continue;
      seen.add(i);
      const p = program[i];
      if (p.kind === "op" && (p.opcode === RETURN || p.opcode === QUIT)) continue;
      if (p.kind === "jump") {
        todo.push(labels.get(p.label));
        if (p.opcode === JUMP) continue;
      }
      if (p.kind === "call" && !calls.has(p.name)) calls.set(p.name, { callee: p.name, word: p.word });
      todo.push(i + 1);
    }
    return [...calls.values()];
  };
  const MAIN = "(start)";
  const graph = new Map([[MAIN, callsFrom(0)], ...[...subIndex].map(([name, i]) => [name, callsFrom(i)])]);

  const warnings = [];
  const warn = (word, message) => warnings.push({ message, line: word.line, column: word.column });
  const callStack = `the ${limits.name}'s call stack holds ${limits.callStack}`;

  // Cycles: depth-first search; a call to a subroutine still on the path closes a cycle.
  const state = new Map();                              // name -> "open" | "done"
  const path = [], reported = new Set();
  const visit = (name) => {
    state.set(name, "open");
    path.push(name);
    for (const { callee, word } of graph.get(name)) {
      if (state.get(callee) === "open") {
        const cycle = [...path.slice(path.indexOf(callee)), callee];
        const key = [...new Set(cycle)].sort().join(" ");
        if (!reported.has(key)) {
          reported.add(key);
          warn(word, cycle.length === 2
            ? `${callee} can call itself before returning, so the call stack can overflow at run time (${callStack}).`
            : `${callee} can call itself before returning (${cycle.join(" → ")}), so the call stack can overflow at run time (${callStack}).`);
        }
      } else if (!state.has(callee)) visit(callee);
    }
    path.pop();
    state.set(name, "done");
  };
  visit(MAIN);
  for (const name of subIndex.keys()) if (!state.has(name)) visit(name);
  if (warnings.length) return warnings;

  // No cycles: the deepest chain from the start, and from each of the first 128 subroutines,
  // which USB or serial can start (counted as one open call, to be safe).
  const deepest = new Map();                            // name -> { depth, chain, word }
  const depth = (name) => {
    if (deepest.has(name)) return deepest.get(name);
    let best = { depth: 0, chain: [name], word: null };
    for (const { callee, word } of graph.get(name)) {
      const d = depth(callee);
      if (d.depth + 1 > best.depth) best = { depth: d.depth + 1, chain: [name, ...d.chain], word: d.word ?? word };
    }
    deepest.set(name, best);
    return best;
  };
  const starts = [{ ...depth(MAIN) }];
  for (const [name, s] of subs) {
    if (s.number >= 128) continue;
    const d = depth(name);
    starts.push({ ...d, depth: d.depth + 1, word: d.word ?? s.word });
  }
  const worst = starts.reduce((a, b) => (b.depth > a.depth ? b : a));
  if (worst.depth > limits.callStack)
    warn(worst.word, `Subroutine calls can nest ${worst.depth} deep (${worst.chain.join(" → ")}), more than ${callStack}.`);
  return warnings;
}

export class ScriptError extends Error {
  constructor(message, line, column) {
    super(`Line ${line}, column ${column}: ${message}`);
    this.name = "ScriptError";
    this.line = line;
    this.column = column;
  }
}

// CRC-16/ARC (polynomial 0xA001 reflected, initial value 0), as the SDK computes SCRIPT_CRC.
export function crc16(bytes, crc = 0) {
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

// Splits the source into words with their positions. Words are separated by spaces and tabs;
// "#" starts a comment to the end of the line, even inside a word; a "\r" at a line's end is
// dropped. Words are upper-cased: the language ignores case.
function tokenize(source) {
  const words = [];
  source.split("\n").forEach((rawLine, i) => {
    let line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const hash = line.indexOf("#");
    if (hash >= 0) line = line.slice(0, hash);
    for (const m of line.matchAll(/[^ \t]+/g))
      words.push({ text: m[0].toUpperCase(), line: i + 1, column: m.index + 1 });
  });
  return words;
}

const DECIMAL = /^-?[0-9]+$/, DECIMAL_LIKE = /^-?[0-9.]+$/, HEX = /^0X[0-9A-F]+$/;
const looksLikeNumber = (text) => DECIMAL_LIKE.test(text) || HEX.test(text);

// Why a word can't name a subroutine, or null if it can: keywords, commands and anything that
// looks like a number are refused. Case doesn't matter. Shared with sequence-script.js.
export function subroutineNameProblem(word) {
  const text = word.toUpperCase();
  if (KEYWORDS.includes(text)) return "it's a keyword";
  if (text in OPCODES) return "it's a command";
  if (looksLikeNumber(text)) return "it looks like a number";
  return null;
}

// A number word's value, or a ScriptError.
function parseNumber(word) {
  const fail = (message) => { throw new ScriptError(message, word.line, word.column); };
  if (HEX.test(word.text)) {
    const value = parseInt(word.text.slice(2), 16);
    if (value > 0xffff) fail(`${word.text} is too big: hex numbers go up to 0xFFFF.`);
    if (value === 0xffff) fail("0xFFFF isn't accepted (Pololu's compiler turns it into 0); write -1.");
    return value > 0x7fff ? value - 0x10000 : value;
  }
  if (!DECIMAL.test(word.text)) fail(`${word.text} isn't a whole number.`);
  const value = Number(word.text);
  if (value < -32768 || value > 32767) fail(`${word.text} is out of range: numbers go from -32768 to 32767.`);
  return value === 0 ? 0 : value;                       // no -0
}

// Instructions: { kind, word, ... } where kind is
//   "op" (opcode), "literal" (values, and words: each value's word, as a run of numbers can
//   span lines), "jump" (opcode, label), "call" (name),
//   "label" (name), "sub" (name). Labels and subs take no bytes.
export function compileScript(source, { mini = false } = {}) {
  const limits = mini ? SCRIPT_LIMITS.mini : SCRIPT_LIMITS.micro;
  const words = tokenize(source);
  const program = [];
  const labels = new Map();      // name -> instruction index; user labels get a "USER_" prefix
  const subs = new Map();        // name -> { word, index, number }
  const blocks = [];             // open blocks: { type: "BEGIN" | "IF" | "ELSE", id, word }
  let nextBlock = 0;
  const error = (word, message) => new ScriptError(message, word.line, word.column);

  const addLabel = (name, word) => {
    labels.set(name, program.length);
    program.push({ kind: "label", name, word });
  };
  const addJump = (opcode, label, word) => program.push({ kind: "jump", opcode, label, word });
  const start = (id) => `block_${id}_start`, end = (id) => `block_${id}_end`;

  for (let i = 0; i < words.length; i++) {
    const word = words[i], text = word.text;

    if (text === "GOTO" || text === "SUB") {
      const name = words[++i];
      if (!name) break;                                  // Pololu ignores a trailing GOTO or SUB
      if (text === "GOTO") { addJump(JUMP, "USER_" + name.text, name); continue; }
      const problem = subroutineNameProblem(name.text);
      if (problem) throw error(name, `${name.text} can't be a subroutine name: ${problem}.`);
      if (subs.has(name.text)) throw error(name, `Subroutine ${name.text} is already defined.`);
      if (subs.size >= limits.subroutines)
        throw error(name, `Too many subroutines: the ${limits.name} allows ${limits.subroutines}.`);
      subs.set(name.text, { word: name, number: subs.size, index: program.length });
      program.push({ kind: "sub", name: name.text, word: name });
      continue;
    }

    if (text.endsWith(":")) {
      const name = "USER_" + text.slice(0, -1);
      if (labels.has(name)) throw error(word, `Label ${text.slice(0, -1)} is already defined.`);
      addLabel(name, word);
      continue;
    }

    switch (text) {
      case "BEGIN": {
        const id = nextBlock++;
        blocks.push({ type: "BEGIN", id, word });
        addLabel(start(id), word);
        continue;
      }
      case "WHILE": {
        const block = blocks.at(-1);
        if (!block || block.type !== "BEGIN") throw error(word, "WHILE must be directly inside BEGIN…REPEAT.");
        addJump(JUMP_Z, end(block.id), word);
        continue;
      }
      case "REPEAT": {
        const block = blocks.at(-1);
        if (!block || block.type !== "BEGIN") throw error(word, "REPEAT without a matching BEGIN.");
        blocks.pop();
        addJump(JUMP, start(block.id), word);
        addLabel(end(block.id), word);
        continue;
      }
      case "IF": {
        const id = nextBlock++;
        blocks.push({ type: "IF", id, word });
        addJump(JUMP_Z, end(id), word);
        continue;
      }
      case "ELSE": {
        const block = blocks.at(-1);
        if (!block || block.type !== "IF")
          throw error(word, block?.type === "ELSE" ? "An IF can have only one ELSE." : "ELSE without a matching IF.");
        blocks.pop();
        const id = nextBlock++;
        addJump(JUMP, end(id), word);
        addLabel(end(block.id), word);
        blocks.push({ type: "ELSE", id, word });
        continue;
      }
      case "ENDIF": {
        const block = blocks.at(-1);
        if (!block || (block.type !== "IF" && block.type !== "ELSE")) throw error(word, "ENDIF without a matching IF.");
        blocks.pop();
        addLabel(end(block.id), word);
        continue;
      }
    }

    if (text in OPCODES) {
      if (COMPILER_ONLY.has(text)) throw error(word, `${text} can't be used in a script: the compiler generates it.`);
      if (MINI_ONLY.has(text) && !mini) throw error(word, `${text} is only available on the Mini Maestro 12, 18 and 24.`);
      program.push({ kind: "op", opcode: OPCODES[text], word });
      continue;
    }

    if (looksLikeNumber(text)) {
      const value = parseNumber(word);
      const last = program.at(-1);
      if (last?.kind === "literal") {
        if (last.values.length >= limits.stack)
          throw error(word, `Too many numbers in a row: the ${limits.name}'s stack holds ${limits.stack}.`);
        last.values.push(value);
        last.words.push(word);
      } else {
        program.push({ kind: "literal", values: [value], word, words: [word] });
      }
      continue;
    }

    program.push({ kind: "call", name: text, word });
  }

  if (blocks.length) {
    const block = blocks.at(-1);
    const closer = block.type === "BEGIN" ? "REPEAT" : "ENDIF";
    throw error(block.word, `${block.type} is never closed with ${closer}.`);
  }

  // Sizes, then addresses.
  const callSize = (inst) => {
    const sub = subs.get(inst.name);
    if (!sub) throw error(inst.word, `Don't know ${inst.name}: it isn't a command, number or subroutine.`);
    return sub.number < 128 ? 1 : 3;
  };
  const literalSize = (values) => {
    const small = values.every((v) => v >= 0 && v <= 255);
    return values.length === 1 ? (small ? 2 : 3) : 2 + values.length * (small ? 1 : 2);
  };
  const size = (inst) => {
    switch (inst.kind) {
      case "op": return 1;
      case "jump": return 3;
      case "call": return callSize(inst);
      case "literal": return literalSize(inst.values);
      default: return 0;                                // label, sub
    }
  };
  const addresses = [];
  let address = 0;
  for (const inst of program) { addresses.push(address); address += size(inst); }
  for (const sub of subs.values()) sub.address = addresses[sub.index];

  // Bytes.
  const bytes = [];
  const lines = [];                                     // [line, address, length] per instruction
  const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
  for (const [n, inst] of program.entries()) {
    const at = bytes.length;
    switch (inst.kind) {
      case "op": bytes.push(inst.opcode); break;
      case "jump": {
        if (!labels.has(inst.label)) throw error(inst.word, `Label ${inst.label.slice(5)} isn't defined.`);
        bytes.push(inst.opcode, ...u16(addresses[labels.get(inst.label)]));
        break;
      }
      case "call": {
        const sub = subs.get(inst.name);
        if (sub.number < 128) bytes.push(0x80 + sub.number);
        else bytes.push(CALL, ...u16(sub.address));
        break;
      }
      case "literal": {
        const v = inst.values, small = v.every((x) => x >= 0 && x <= 255);
        if (v.length === 1) bytes.push(...(small ? [LITERAL8, v[0]] : [LITERAL, ...u16(v[0])]));
        else if (small) bytes.push(LITERAL8_N, v.length, ...v);
        else bytes.push(LITERAL_N, v.length * 2, ...v.flatMap(u16));
        break;
      }
    }
    if (bytes.length > at) lines.push([inst.word.line, at, bytes.length - at]);
    if (bytes.length - at !== size(inst) || at !== addresses[n]) throw new Error("script compiler: size mismatch");
  }

  // Subroutine table: entry n (at 2n) is subroutine n's address, for the first 128. On the
  // board unused entries are 0xFF (erased flash); in the CRC they count as 0.
  const subroutines = [...subs].map(([name, s]) => ({
    name, number: s.number, address: s.address, opcode: s.number < 128 ? 0x80 + s.number : CALL, index: s.index,
  }));
  const subroutineTable = new Uint8Array(256).fill(0xff);
  const crcTable = new Uint8Array(256);
  for (const s of subroutines) {
    if (s.number >= 128) continue;
    subroutineTable.set(u16(s.address), 2 * s.number);
    crcTable.set(u16(s.address), 2 * s.number);
  }
  const bytecode = Uint8Array.from(bytes);
  const warnings = callDepthWarnings(program, labels, subs, limits);
  return { mini, bytecode, subroutines, subroutineTable, crc: crc16(bytecode, crc16(crcTable)), lines, warnings, program, labels };
}
