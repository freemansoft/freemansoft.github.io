// An experimental static stack analysis for the Script tab's stack column: what's on the stack
// after each line of a script, worked out without running it. No USB or page code here.
//
//   analyzeStack(compiled, source)
//     -> { lines: [{ text, warn, title } | null, ...] (one per source line, index = line - 1),
//          warnings: [{ line, column, message }] }
//
// compiled is compileScript's result (its program, labels and subroutines; mini says which
// limits apply); source is the script's text. title is the line's full text, then the details
// behind it, for its tooltip.
//
// How it works (analyze, below): every path through the program is followed with a model of
// the stack, whose values are kept as expressions: a number, "pos(ch 2)", "x × 100". Each
// command's effect comes from its inputs in script-commands.js. Where paths meet (after IF … ELSE
// … ENDIF, at the top of a loop) the stacks are merged. A value that differs between them gets a
// name, n1, n2…: a number that changes, as a loop counter does, so `n1 80 plus` shows "n1 + 80".
// The line where it starts says what it is: "n1 starts as 0, then n1 + 80 each pass", or "n1 is
// 6000 or 8000" after IF … ELSE. Where the paths hold different numbers of values, the depth is no
// longer known: shown as "…" below the values that are. "?" is a value that can't be known.
//
// Subroutines are analyzed once each, with their arguments named (x, or a, b, c…, deepest
// first): how many numbers they take, what they give back, and what their commands are given.
// A call applies that to the caller's values, so `40 step` shows step's servo getting 4000.
// Each GET_MS reading is named (ms, or ms1, ms2… when there are several, and per call when it's
// in a subroutine), since each reads a different time.
//
// Warnings, for what goes wrong only when the script runs. Found by step:
//   - a command that needs more numbers than are on the stack (stack underflow);
//   - more numbers than the stack holds (overflow), where the stack first goes over;
//   - POKE to a place past the top of the stack.
// By judgeMeetings:
//   - a loop that leaves a different number of values each time round (it overflows or runs
//     out), except one that tests DEPTH, which is meant to use up the stack;
//   - the ways into a line (IF and ELSE) leaving different numbers of values.
// By describe:
//   - a subroutine that can return with different numbers of values;
//   - code that never runs;
//   - a script too complicated to follow all the way.
//
// A line ending in "#: name" names the value it leaves on top, for the lines after it. A line
// that's only a comment shows "#", so the column's lines are easy to match with the script's.

import { OPCODES } from "./script-compiler.js";
import { SCRIPT_LIMITS } from "./models/script-limits.js";
import { COMMANDS } from "./script-commands.js";

const NAMES = Object.fromEntries(Object.entries(OPCODES).map(([name, op]) => [op, name]));
const INPUTS = new Map(COMMANDS.map((c) => [c.name, c.in]));
const MAX_TEXT = 30;          // longest text shown for one value before its inner parts become "…"
const MAX_SHOWN = 6;          // values shown per line; deeper ones are counted
const MAX_STEPS = 200000;     // a safety limit on the work for one script
const MAX_EFFECTS = 4;        // a call's commands listed in its tooltip

// ---- Values ----
// { k: "lit", n } a known number; { k: "op", name, args } a command's result (GET_MS's also has
// at, its instruction, and via, the calls it came back through); { k: "param", name } a
// subroutine argument; { k: "named", name } from "#: name"; { k: "vary", at, pos, ret } differs
// between the paths that meet at instruction at (ret: where a subroutine's returns meet),
// pos from the top, shown as n1, n2…; { k: "unknown" }. depthOf marks DEPTH's result, so WHILE
// can tell a DEPTH loop.

const s16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;
const lit = (n, extra = {}) => ({ k: "lit", n: s16(n), ...extra });
const UNKNOWN = { k: "unknown" };
const isLit = (v) => v.k === "lit";
const key = (v) => JSON.stringify(v);
// The value a GET_MS at instruction at reads.
const reading = (at) => ({ k: "op", name: "GET_MS", args: [], at });
// Map keys for the names of vary values and timer readings.
const varyKey = (v) => `${v.ret ? "r" : ""}${v.at}.${v.pos}`;
const readingKey = (v) => `${v.at}|${(v.via ?? []).join("/")}`;

// [result or null when not certain, symbol]. Division, MOD and SHIFT_RIGHT are folded only for
// non-negative numbers, where the Maestro's result is certain.
const BINARY = {
  PLUS: [(a, b) => a + b, "+"], MINUS: [(a, b) => a - b, "−"], TIMES: [(a, b) => Math.imul(a, b), "×"],
  DIVIDE: [(a, b) => (a >= 0 && b > 0 ? Math.trunc(a / b) : null), "÷"],
  MOD: [(a, b) => (a >= 0 && b > 0 ? a % b : null), "mod"],
  MIN: [Math.min, "min"], MAX: [Math.max, "max"],
  EQUALS: [(a, b) => +(a === b), "="], NOT_EQUALS: [(a, b) => +(a !== b), "≠"],
  LESS_THAN: [(a, b) => +(a < b), "<"], GREATER_THAN: [(a, b) => +(a > b), ">"],
  LOGICAL_AND: [(a, b) => +(a !== 0 && b !== 0), "and"], LOGICAL_OR: [(a, b) => +(a !== 0 || b !== 0), "or"],
  BITWISE_AND: [(a, b) => a & b, "&"], BITWISE_OR: [(a, b) => a | b, "|"], BITWISE_XOR: [(a, b) => a ^ b, "^"],
  SHIFT_LEFT: [(a, b) => (b >= 0 && b < 16 ? a << b : null), "<<"],
  SHIFT_RIGHT: [(a, b) => (a >= 0 && b >= 0 && b < 16 ? a >> b : null), ">>"],
};
const UNARY = {
  NEGATE: [(a) => -a, (x) => `−${x}`], LOGICAL_NOT: [(a) => +(a === 0), (x) => `not ${x}`],
  BITWISE_NOT: [(a) => ~a, (x) => `~${x}`], POSITIVE: [(a) => +(a > 0), (x) => `${x} > 0`],
  NEGATIVE: [(a) => +(a < 0), (x) => `${x} < 0`], NONZERO: [(a) => +(a !== 0), (x) => `${x} ≠ 0`],
};
// Commands that leave one result, from the command table. (Those with their own case in step,
// such as DEPTH and PEEK, never reach the check.)
const RESULTS = new Set(COMMANDS.filter((c) => c.out.length === 1).map((c) => c.name));

// A command's result, worked out when its arguments are known numbers.
function op(name, args) {
  if (args.length && args.every(isLit)) {
    const r = (BINARY[name]?.[0] ?? UNARY[name]?.[0])?.(...args.map((a) => a.n));
    if (r !== null && r !== undefined) return lit(r);
  }
  return { k: "op", name, args };
}

// A subroutine's value with its arguments replaced by the caller's values. via is the call's
// instruction index: a timer reading made inside the subroutine is a different reading for each
// call, so it's marked with the call (and the calls it came back through).
function substitute(v, params, args, via) {
  if (v.k === "param") return args[params.findIndex((p) => p.name === v.name)] ?? UNKNOWN;
  if (v.k === "op" && v.name === "GET_MS") return { ...v, via: [via, ...(v.via ?? [])] };
  if (v.k === "op") return op(v.name, v.args.map((a) => substitute(a, params, args, via)));
  return v;
}

// ---- Text ----
// names: { vary: varyKey -> "n1", ms: readingKey -> "ms1" }, made by describe.

const infix = (v) => v.k === "op" && ((BINARY[v.name] && v.name !== "MIN" && v.name !== "MAX") || UNARY[v.name]);

// A value as text, showing d levels of its parts; deeper parts become "…".
function valueText(v, d, names) {
  switch (v.k) {
    case "lit": return String(v.n);
    case "param": case "named": return v.name;
    case "unknown": return "?";
    case "vary": return names.vary.get(varyKey(v)) ?? "n";
  }
  if (v.name === "GET_MS") return names.ms.get(readingKey(v)) ?? "ms";
  if (v.name === "GET_MOVING_STATE") return "moving";
  if (v.name === "DEPTH") return "depth";
  if (v.name === "GET_POSITION") return `pos(ch ${isLit(v.args[0]) ? v.args[0].n : d > 0 ? valueText(v.args[0], d - 1, names) : "…"})`;
  if (d === 0) return "…";
  const inner = (a) => valueText(a, d - 1, names);
  const part = (a) => { const t = inner(a); return infix(a) && t !== "…" ? `(${t})` : t; };
  if (v.name === "PEEK") return `peek(${inner(v.args[0])})`;
  if (v.name === "MIN" || v.name === "MAX") return `${v.name.toLowerCase()}(${inner(v.args[0])}, ${inner(v.args[1])})`;
  if (BINARY[v.name]) return `${part(v.args[0])} ${BINARY[v.name][1]} ${part(v.args[1])}`;
  if (UNARY[v.name]) return UNARY[v.name][1](part(v.args[0]));
  return "?";
}
function render(v, names) {
  for (let d = 3; d > 0; d--) { const t = valueText(v, d, names); if (t.length <= MAX_TEXT) return t; }
  return valueText(v, 0, names);
}

// A stack, bottom to top: "… · 3 more · a · b".
function stackText(s, names) {
  if (!s.vals.length) return s.open ? "…" : "empty";
  const shown = s.vals.slice(-MAX_SHOWN).map((v) => render(v, names)), hidden = s.vals.length - shown.length;
  return (s.open ? "… · " : "") + (hidden ? `${hidden} more · ` : "") + shown.join(" · ");
}

// What a command or call was given. Short, for the column: "pwm(on time 2040, period 4080)";
// long, for the tooltip, with a call's own commands: "step 40: servo target 4000, channel 0".
const argsText = (t, names) => t.ins.map((n, k) => `${n} ${render(t.args[k], names)}`).join(", ");
function given(t, names, short) {
  if (t.call === undefined) return short ? `${t.name.toLowerCase()}(${argsText(t, names)})` : `${t.name.toLowerCase()} ${argsText(t, names)}`;
  if (t.takesAll) return short ? `${t.call}(the whole stack)` : `${t.call}: uses up the stack`;
  if (t.drains) return short ? `${t.call}(numbers until they run out)` : `${t.call}: keeps taking numbers until the stack runs out`;
  const args = t.args.map((a) => render(a, names)).join(", ");
  if (short) return `${t.call}(${args})`;
  const effects = t.effects.slice(0, MAX_EFFECTS).map((e) => given(e, names, false));
  return `${t.call}${args ? ` ${args}` : ""}` +
    (effects.length ? `: ${effects.join("; ")}${t.effects.length > MAX_EFFECTS ? "; …" : ""}` : "");
}

const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? "th"}`;
const paramNames = (n) => (n === 1 ? ["x"] : Array.from({ length: n }, (_, i) => (i < 26 ? String.fromCharCode(97 + i) : `p${i + 1}`)));

// ---- Stacks ----
// { vals (bottom to top), open: values below these aren't known, whole: vals is the whole stack
// (in a subroutine it's only what the subroutine has, until DEPTH shows it empty), pulled: how
// many numbers a subroutine took from its caller }.

// Whether a stack is known exactly, all of it: what DEPTH, PEEK, POKE and overflow need.
const exact = (s) => s.whole && !s.open;
// After something whose effect on the stack can't be known: nothing on it is known.
const forget = (s) => { s.vals = []; s.open = true; s.whole = false; };
// Instructions that do something (labels and SUB only mark places).
const isCode = (p) => p.kind !== "label" && p.kind !== "sub";

// Two stacks meeting at instruction at (ret: a subroutine's returns). A value that differs
// becomes the same vary value each time (place and position from the top), so following a loop
// again doesn't change it.
function merge(a, b, at, ret = false) {
  // In a subroutine, two stacks at the same depth relative to its start can have taken different
  // numbers of the caller's values: line them up, counting the ones not yet taken as unknown.
  if (a.open && b.open && a.pulled !== b.pulled && a.vals.length - a.pulled === b.vals.length - b.pulled) {
    const pulled = Math.max(a.pulled, b.pulled);
    const pad = (x) => ({ ...x, vals: [...Array(pulled - x.pulled).fill(UNKNOWN), ...x.vals], pulled });
    a = pad(a); b = pad(b);
  }
  const open = a.open || b.open || a.vals.length !== b.vals.length;
  const n = open ? Math.min(a.vals.length, b.vals.length) : a.vals.length;
  const vals = [];
  for (let pos = n; pos > 0; pos--) {
    const x = a.vals.at(-pos), y = b.vals.at(-pos);
    vals.push(key(x) === key(y) ? x : { k: "vary", at, pos, ...(ret ? { ret } : {}) });
  }
  return { vals, open, whole: a.whole && b.whole, pulled: Math.max(a.pulled, b.pulled) };
}

// ---- The analysis ----

export function analyzeStack(compiled, source) {
  const sourceLines = source.split("\n");
  if (!compiled.program.length) return { lines: sourceLines.map(() => null), warnings: [] };
  return describe(analyze(compiled, sourceLines), sourceLines);
}

// Follows the program: the stack on the way into every instruction reached, from the start and
// from each subroutine; what each instruction leaves and is given; subroutine summaries; loops
// and joins whose paths had different depths; and what each n1, n2… is made of.
function analyze(compiled, sourceLines) {
  const { program, labels } = compiled;
  const limits = compiled.mini ? SCRIPT_LIMITS.mini : SCRIPT_LIMITS.micro;
  // "#: name" at the end of a line.
  const named = new Map();
  sourceLines.forEach((l, i) => { const m = l.match(/#:\s*([^\s#]+)\s*$/); if (m) named.set(i + 1, m[1]); });
  // The word an instruction ends on: a run of numbers (one instruction) can span lines.
  const endWord = (p) => (p.kind === "literal" ? p.words.at(-1) : p.word);
  const endLine = (p) => endWord(p).line;
  const lastOnLine = new Map();
  program.forEach((p, i) => { if (isCode(p)) lastOnLine.set(endLine(p), i); });
  const subAt = new Map(compiled.subroutines.map((s) => [s.name, s.index]));
  const isOp = (i, name) => program[i]?.kind === "op" && NAMES[program[i].opcode] === name;
  const summaries = new Map(), BUSY = { busy: true };
  // The tops of loops: labels a jump goes back to.
  const loopTops = new Set(program.flatMap((p, i) => (p.kind === "jump" && labels.get(p.label) <= i ? [labels.get(p.label)] : [])));
  let steps = 0, gaveUp = false;

  // One instruction's effect: the stacks it leads to, [[instruction index, stack], ...]. With
  // rec, also records the stack after it, what its commands were given, and warnings.
  function step(i, input, counting, rec) {
    const p = program[i], s = { ...input, vals: [...input.vals] };
    const warn = (message, short, word = endWord(p)) => rec?.warnings.push({ line: word.line, column: word.column, message, short });
    const need = (n, what) => {
      if (!s.open && s.vals.length < n)
        warn(`${what} needs ${n} number${n === 1 ? "" : "s"}, but the stack has ${s.vals.length || "none"} here.`, "too few numbers");
    };
    const pop = () => {
      if (s.vals.length) return s.vals.pop();
      if (s.open && counting) s.pulled = Math.min(s.pulled + 1, limits.stack);
      s.open = true;                                       // underflow (warned by need) or a caller's value
      return UNKNOWN;
    };
    const push = (...vs) => s.vals.push(...vs);
    const took = (name, ins, args) => rec?.took.push({ name, ins, args });
    const done = (next) => {
      if (named.has(endLine(p)) && lastOnLine.get(endLine(p)) === i && s.vals.length)
        s.vals[s.vals.length - 1] = { k: "named", name: named.get(endLine(p)) };
      // Overflow, warned where the stack first goes over the limit: for a run of numbers, at the
      // number that goes over.
      const before = exact(input) ? input.vals.length : 0;
      if (exact(s) && s.vals.length > limits.stack && before <= limits.stack) {
        const over = p.kind === "literal" ? limits.stack + 1 : s.vals.length;
        const word = p.kind === "literal" ? p.words[limits.stack - before] : endWord(p);
        warn(`The stack holds ${limits.stack} numbers on the ${limits.name}; here it would have ${over}.`, "overflow", word);
      }
      if (rec) rec.out = s;
      return next;
    };

    switch (p.kind) {
      case "label": case "sub": return done([[i + 1, s]]);
      case "literal": push(...p.values.map((n) => lit(n))); return done([[i + 1, s]]);
      case "jump": {
        const target = labels.get(p.label);
        if (p.opcode === OPCODES.JUMP) return done([[target, s]]);
        need(1, p.word.text);
        const cond = pop();
        // WHILE on DEPTH leaves the loop only when the stack is empty.
        const exit = cond.depthOf ? { vals: [], open: false, whole: true, pulled: s.pulled } : s;
        return done([[i + 1, s], [target, exit]]);
      }
      case "call": {
        const sub = summarize(p.name);
        const name = p.name.toLowerCase();
        if (sub === BUSY) { forget(s); return done([[i + 1, s]]); }
        let args = [];
        if (sub.takesAll) {
          s.vals = []; s.open = false; s.whole = true;
          rec?.took.push({ call: name, takesAll: true });
        } else if (sub.drains) {
          forget(s);
          rec?.took.push({ call: name, drains: true });
        } else {
          need(sub.takes, name);
          for (let k = 0; k < sub.takes; k++) args.unshift(pop());
          rec?.took.push({ call: name, args, effects: sub.effects.map((e) => ({ ...e, args: e.args.map((a) => substitute(a, sub.params, args, i)) })) });
        }
        if (sub.noReturn) return done([]);
        if (sub.outs) push(...sub.outs.map((v) => substitute(v, sub.params, args, i)));
        else forget(s);
        return done([[i + 1, s]]);
      }
    }

    const name = NAMES[p.opcode];
    switch (name) {
      case "QUIT": case "RETURN": return done([]);
      case "DEPTH": push(exact(s) ? lit(s.vals.length, { depthOf: true }) : { k: "op", name, args: [], depthOf: true }); break;
      case "GET_MS": push(reading(i)); break;
      case "DROP": need(1, "DROP"); pop(); break;
      case "DUP": { need(1, "DUP"); const x = pop(); push(x, x); break; }
      case "OVER": { need(2, "OVER"); const b = pop(), a = pop(); push(a, b, a); break; }
      case "SWAP": { need(2, "SWAP"); const b = pop(), a = pop(); push(b, a); break; }
      case "ROT": { need(3, "ROT"); const c = pop(), b = pop(), a = pop(); push(b, c, a); break; }
      case "PICK": {
        need(1, "PICK");
        const n = pop();
        if (isLit(n) && n.n >= 0 && n.n < s.vals.length) push(s.vals.at(-1 - n.n));
        else { if (isLit(n) && !s.open) need(n.n + 1, `${n.n} PICK`); push(UNKNOWN); }
        break;
      }
      case "ROLL": {
        need(1, "ROLL");
        const n = pop();
        if (isLit(n) && n.n >= 0 && n.n < s.vals.length) push(...s.vals.splice(-1 - n.n, 1));
        else s.vals = s.vals.map(() => UNKNOWN);
        break;
      }
      case "PEEK": {
        need(1, "PEEK");
        const n = pop();
        const known = exact(s) && isLit(n) && n.n >= 0 && n.n < s.vals.length;
        push(known ? s.vals[n.n] : op("PEEK", [n]));
        break;
      }
      case "POKE": {
        need(2, "POKE");
        const n = pop(), v = pop();
        if (exact(s) && isLit(n)) {
          if (n.n >= 0 && n.n < s.vals.length) s.vals[n.n] = v;
          else warn(`POKE writes place ${n.n} from the bottom, but the stack has ${s.vals.length || "nothing"} there.`, "POKE past the stack");
        }
        took(name, ["value", "place"], [v, n]);
        break;
      }
      default: {
        const ins = INPUTS.get(name) ?? [];
        need(ins.length, name);
        const args = [];
        for (let k = 0; k < ins.length; k++) args.unshift(pop());
        if (RESULTS.has(name)) push(op(name, args));
        else if (args.length) took(name, ins, args);
      }
    }
    return done([[i + 1, s]]);
  }

  // Follows every path from start until the stack at each instruction stops changing. Returns
  // the stack on the way into each instruction reached, and where paths first met with
  // different depths: { from, before, now } by instruction index.
  // With pinned (the settled stacks at the tops of loops), starts from those, so that where
  // paths meet inside a loop only settled stacks are merged, not ones from a first time round.
  function follow(start, seed, counting, pinned) {
    const into = new Map([[start, seed], ...(pinned ?? [])]), work = [start], met = new Map(), queued = new Set([start]);
    const visited = new Set();                            // pinned tops already followed
    while (work.length) {
      if (++steps > MAX_STEPS) { gaveUp = true; break; }
      const i = work.pop();
      queued.delete(i);
      for (const [j, out] of step(i, into.get(i), counting, null)) {
        if (j >= program.length) continue;
        const before = into.get(j);
        if (before && !before.open && !out.open && before.vals.length !== out.vals.length && !met.has(j))
          met.set(j, { from: i, before: before.vals.length, now: out.vals.length });
        // Paths meet only at labels (every jump lands on one); elsewhere the newer stack, from the
        // one way in, replaces the older.
        const merged = before && program[j].kind === "label" ? merge(before, out, j) : out;
        const fresh = pinned?.has(j) && !visited.has(j);
        if (!before || key(merged) !== key(before) || fresh) {
          into.set(j, merged);
          if (fresh) visited.add(j);
          if (!queued.has(j)) { work.push(j); queued.add(j); }
        }
      }
    }
    return { into, met };
  }
  function run(start, seed, counting) {
    const first = follow(start, seed, counting, null);
    const pinned = new Map([...first.into].filter(([j]) => loopTops.has(j)));
    const second = follow(start, seed, counting, pinned);
    // Loops are judged by the first pass (the second starts from their settled, merged tops);
    // places where IF and ELSE meet, by the second.
    const met = new Map([...[...first.met].filter(([j, m]) => m.from >= j), ...[...second.met].filter(([j, m]) => m.from < j)]);
    return { into: second.into, met };
  }

  // The stack after each instruction reached, what it was given, and its warnings.
  function record(result) {
    const recs = new Map();
    for (const [i, s] of result.into) {
      const rec = { took: [], warnings: [] };
      step(i, s, false, rec);
      recs.set(i, rec);
    }
    return recs;
  }

  // A subroutine: how many numbers it takes (or whether it uses up the stack), what it gives
  // back, and the commands it runs, with its arguments named.
  function summarize(name) {
    if (summaries.has(name)) return summaries.get(name);
    summaries.set(name, BUSY);
    const at = subAt.get(name);
    const returns = (r) => [...r.into].filter(([i]) => isOp(i, "RETURN")).map(([, s]) => s);
    // First pass: how many of the caller's numbers it reaches.
    const first = run(at, { vals: [], open: true, whole: false, pulled: 0 }, true);
    const takesAll = returns(first).some((s) => s.whole);
    const reach = takesAll ? 0 : Math.max(0, ...[...first.into.values()].map((s) => s.pulled));
    // A loop that keeps taking the caller's numbers reaches the stack's limit: it has no fixed
    // number of arguments (and runs the stack out).
    const drains = reach >= limits.stack, takes = drains ? 0 : reach;
    const params = paramNames(takes).map((n) => ({ k: "param", name: n }));
    // Second pass: with those numbers named.
    const result = run(at, takesAll || drains ? { vals: [], open: true, whole: false, pulled: 0 } : { vals: params, open: false, whole: false, pulled: 0 }, false);
    // For a loop that keeps taking numbers, how many it takes each time round: follow it from a
    // full stack of unknown numbers, and keep only what that says about its loops.
    if (drains) {
      const full = run(at, { vals: Array(limits.stack).fill(UNKNOWN), open: false, whole: false, pulled: 0 }, false);
      for (const [j, m] of full.met) if (m.from >= j) result.met.set(j, m);
    }
    const ends = returns(result);
    const end = ends.length ? ends.reduce((a, b) => merge(a, b, at, true)) : null;
    const mixed = ends.every((e) => !e.open) && new Set(ends.map((e) => e.vals.length)).size > 1;
    const recs = record(result);
    // Its commands, for the tooltip at each call (not ones given values it can't know).
    const effects = [...recs.values()].flatMap((r) => r.took).filter((t) => t.call === undefined && !t.args.some((a) => a.k === "unknown"));
    const summary = { name, takes, takesAll, drains, params, result, recs, effects, mixed,
      noReturn: !ends.length, outs: end && !end.open ? end.vals : null };
    summaries.set(name, summary);
    return summary;
  }

  // Main program, then every subroutine (called or not).
  const main = run(0, { vals: [], open: false, whole: true, pulled: 0 }, false);
  const contexts = [{ result: main, recs: record(main) }];
  for (const name of subAt.keys()) { const s = summarize(name); contexts.push({ result: s.result, recs: s.recs }); }
  const owner = new Map();
  for (const c of contexts) for (const i of c.result.into.keys()) if (!owner.has(i)) owner.set(i, c);

  const { loopAt, joinAt } = judgeMeetings(contexts, program, isOp, limits);

  return { program, labels, endLine, isOp, contexts, owner, summaries, loopAt, joinAt, defined: defineVaries(), gaveUp };

  // What each n1, n2… is, at the label where it starts: its values on the ways in from before,
  // and on the way back round a loop. label index -> [{ value, first: [values], back: [values] | null }]
  function defineVaries() {
    const defined = new Map();
    for (const c of contexts) for (const [j, st] of c.result.into) {
      if (program[j].kind !== "label") continue;
      const slots = st.vals.filter((v) => v.k === "vary" && !v.ret && v.at === j);
      if (!slots.length) continue;
      const ways = [];                                    // [from, stack arriving here]
      for (const [i, before] of c.result.into) {
        if (i !== j - 1 && program[i].kind !== "jump") continue;
        for (const [to, out] of step(i, before, false, null)) if (to === j) ways.push([i, out]);
      }
      ways.sort((x, y) => x[0] - y[0]);                   // in the order they're written
      const loop = ways.some(([i]) => i >= j);
      defined.set(j, slots.map((v) => {
        const at = (back) => ways.filter(([i]) => (i >= j) === back).map(([, out]) => out.vals.at(-v.pos));
        return { value: v, first: at(false), back: loop ? at(true) : null };
      }));
    }
    return defined;
  }
}

// Where paths met with different numbers on the stack. loopAt, by the jump at the end of a loop:
// { text } for a loop meant to use up the stack, { text, message } for one that grows or shrinks
// it each pass. joinAt, by the label where IF and ELSE meet: the warning.
function judgeMeetings(contexts, program, isOp, limits) {
  const loopAt = new Map(), joinAt = new Map();
  // A loop that tests DEPTH between its top and its first WHILE is meant to use up the stack.
  const testsDepth = (top) => {
    for (let i = top; i < program.length; i++) {
      if (isOp(i, "DEPTH")) return true;
      if (program[i].kind === "jump") return false;
    }
    return false;
  };
  for (const c of contexts) for (const [j, m] of c.result.met) {
    if (m.from >= j) {                                    // a jump back: the end of a loop
      const d = m.now - m.before;
      if (testsDepth(j) && d < 0) loopAt.set(m.from, { text: `↻ uses up the stack, ${-d} each pass` });
      else loopAt.set(m.from, {
        text: d > 0 ? `loop: +${d} each pass` : `loop: −${-d} each pass`,
        message: d > 0
          ? `Each time round this loop the stack grows by ${d}, so it overflows (it holds ${limits.stack}).`
          : `Each time round this loop the stack loses ${-d}, so it runs out.`,
      });
    } else {
      const [x, y] = [m.before, m.now].sort((p, q) => p - q);
      joinAt.set(j, `The ways into here leave different numbers on the stack (${x} and ${y}), so it isn't known how deep it is.`);
    }
  }
  return { loopAt, joinAt };
}

// Turns the analysis into the column: a name for each value that changes and each timer
// reading, then each line's text and tooltip, and the warnings.
function describe(facts, sourceLines) {
  const { program, labels, endLine, isOp, contexts, owner, summaries, loopAt, joinAt, defined, gaveUp } = facts;

  // n1, n2… in program order; ms1, ms2… in the order they're read (or called).
  const varies = new Map(), readings = new Map();      // key -> value
  const collect = (v) => {
    if (v.k === "vary") varies.set(varyKey(v), v);
    else if (v.k === "op" && v.name === "GET_MS") readings.set(readingKey(v), v);
    else if (v.k === "op") v.args.forEach(collect);
  };
  for (let i = 0; i < program.length; i++) if (isOp(i, "GET_MS")) collect(reading(i));
  for (const c of contexts) for (const rec of c.recs.values()) {
    rec.out.vals.forEach(collect);
    for (const t of rec.took) (t.args ?? []).forEach(collect), (t.effects ?? []).forEach((e) => e.args.forEach(collect));
  }
  for (const s of summaries.values()) (s.outs ?? []).forEach(collect);
  const varyOrder = [...varies.values()].sort((a, b) => a.at - b.at || (a.ret ?? 0) - (b.ret ?? 0) || b.pos - a.pos);
  const readOrder = [...readings.values()].sort((a, b) => (a.via?.[0] ?? a.at) - (b.via?.[0] ?? b.at) || a.at - b.at);
  const names = {
    vary: new Map(varyOrder.map((v, n) => [varyKey(v), `n${n + 1}`])),
    ms: new Map(readOrder.map((v, n) => [readingKey(v), readOrder.length > 1 ? `ms${n + 1}` : "ms"])),
  };
  const show = (v) => render(v, names), stack = (s) => stackText(s, names);

  // What each n1, n2… is: "n1 starts as 3968, then n1 + 64 each pass", "n1 is 6000 or 8000".
  const said = (list) => [...new Map(list.filter(Boolean).map((v) => [key(v), show(v)])).values()].join(" or ") || "?";
  const definedText = (d) => d.back ? `${show(d.value)} starts as ${said(d.first)}, then ${said(d.back)} each pass`
    : `${show(d.value)} is ${said(d.first)}`;

  const lines = sourceLines.map(() => null), warnings = [];
  const earlier = new Map();                            // line -> a warning for an earlier line of a run of numbers
  const byLine = new Map();
  for (const i of owner.keys()) {
    const line = endLine(program[i]);
    if (!byLine.has(line)) byLine.set(line, []);
    byLine.get(line).push(i);
  }
  for (const [line, list] of [...byLine].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a - b);
    // Notes for the names this line introduces: a timer reading taken here, or by a call here.
    // With several calls to one subroutine on the line, each is numbered: "the 2nd now".
    const calls = list.filter((i) => program[i].kind === "call");
    const callName = (i) => {
      const same = calls.filter((c) => program[c].name === program[i].name), name = program[i].name.toLowerCase();
      return same.length > 1 ? `the ${ordinal(same.indexOf(i) + 1)} ${name}` : name;
    };
    const readHere = (i) => isOp(i, "GET_MS") ? [`${show(reading(i))} = the time now, in ms`]
      : program[i].kind === "call" ? readOrder.filter((v) => v.via?.[0] === i).map((v) => `${show(v)} = the time when ${callName(i)} reads it, in ms`)
      : [];
    const notes = list.flatMap((i) => [...(defined.get(i) ?? []).map(definedText), ...readHere(i)]);
    // Warnings on this line: { message, short }; a loop's has no short form (its text says it).
    const found = [], took = [];
    const flag = (i, message, short, first = false) => {
      found[first ? "unshift" : "push"]({ message, short });
      warnings.push({ line, column: program[i].word.column, message });
    };
    for (const i of list) {
      const rec = owner.get(i).recs.get(i);
      for (const w of rec.warnings) { warnings.push(w); if (w.line === line) found.push(w); else earlier.set(w.line, w); }
      took.push(...rec.took);
      if (joinAt.has(i)) flag(i, joinAt.get(i), "depth differs");
    }
    const exec = list.filter((i) => isCode(program[i]));
    const subLine = list.find((i) => program[i].kind === "sub");
    let text = "";
    if (subLine !== undefined) {
      const s = summaries.get(program[subLine].name);
      text = subroutineText(s, show);
      if (s.mixed) flag(subLine, `${s.name.toLowerCase()} can return with different numbers on the stack.`, "returns differ");
    } else {
      // The stack after the line: after its last instruction, or where paths meet if it ends at
      // a label (ENDIF, ELSE, BEGIN). A REPEAT line says how the loop leaves the stack instead.
      const lastExec = exec.at(-1), p = program[lastExec ?? list.at(-1)];
      const back = p.kind === "jump" && p.opcode === OPCODES.JUMP && labels.get(p.label) <= lastExec;
      const last = back ? lastExec : list.at(-1), out = owner.get(last).recs.get(last).out;
      if (back && loopAt.has(last)) {
        const loop = loopAt.get(last);
        if (loop.message) flag(last, loop.message, null, true);
        text = loop.text;
      } else if (back) text = out.open ? "↻" : "↻ same stack each pass";
      else if (isOp(last, "RETURN")) text = `returns · leaves ${out.vals.length || out.open ? stack(out) : "nothing"}`;
      else if (isOp(last, "QUIT")) text = "stops";
      else text = stack(out);
      // What the line's commands were given, then the stack it leaves: "pwm(…) → empty".
      if (took.length && !back) text = `${took.map((t) => given(t, names, true)).join(", ")} → ${text}`;
      if (notes.length) text = `${text}   (${notes.join("; ")})`;
    }
    if (!text && !found.length) continue;
    if (found.length) text = found[0].short ? `⚠ ${text ? `${text} · ` : ""}${found[0].short}` : `⚠ ${text}`;
    lines[line - 1] = { text, warn: found.length > 0, title: [text, ...notes, ...took.map((t) => given(t, names, false)), ...found.map((w) => w.message)].join("\n") };
  }
  showRunsOfNumbers();
  markNeverRuns();
  // A "#" beside each line that's only a comment, so the column's lines are easy to match up.
  sourceLines.forEach((l, i) => { if (!lines[i] && l.trimStart().startsWith("#")) lines[i] = { text: "#", warn: false, title: "" }; });
  if (gaveUp) warnings.push({ line: 1, column: 1, message: "The script is too complicated to follow the stack all the way; the stack column may be incomplete." });
  const seen = new Set();
  return {
    lines,
    warnings: warnings.map(({ line, column, message }) => ({ line, column, message }))
      .filter((w) => { const k = `${w.line}:${w.message}`; return !seen.has(k) && seen.add(k); })
      .sort((a, b) => a.line - b.line),
  };

  // A run of numbers over several lines is one instruction, shown on its last line above; each
  // earlier line shows the stack with that line's numbers pushed.
  function showRunsOfNumbers() {
    for (const [i, c] of owner) {
      const p = program[i];
      if (p.kind !== "literal" || p.words[0].line === endLine(p)) continue;
      const into = c.result.into.get(i);
      p.words.forEach((w, k) => {
        if (w.line === endLine(p) || p.words[k + 1]?.line === w.line || lines[w.line - 1]) return;
        const shown = stack({ ...into, vals: [...into.vals, ...p.values.slice(0, k + 1).map((n) => lit(n))] });
        const problem = earlier.get(w.line);
        lines[w.line - 1] = problem ? { text: `⚠ ${shown} · ${problem.short}`, warn: true, title: `${shown}\n${problem.message}` }
          : { text: shown, warn: false, title: shown };
      });
    }
  }

  // Code that never runs: not reached from the start or from any subroutine. The first line of
  // each such stretch gets a warning; it's usually a second loop after one that never ends.
  function markNeverRuns() {
    const NEVER = "This never runs: the code before it doesn't lead here (a loop that never ends, or QUIT, comes first), and nothing jumps here.";
    let warned = false;                                   // this stretch has its warning
    for (let i = 0; i < program.length; i++) {
      const p = program[i];
      if (owner.has(i) || p.kind === "sub") { warned = false; continue; }
      for (const w of p.kind === "literal" ? p.words : [p.word]) {
        if (lines[w.line - 1]) continue;                  // a line that also has code that runs
        if (!warned) {
          warnings.push({ line: w.line, column: w.column, message: NEVER });
          lines[w.line - 1] = { text: "⚠ never runs", warn: true, title: NEVER };
          warned = true;
        } else lines[w.line - 1] = { text: "never runs", warn: false, title: "" };
      }
    }
  }
}

// A subroutine's line: what it takes and gives.
function subroutineText(s, show) {
  const takes = s.takesAll ? "uses up the stack" : s.drains ? "takes ? (a loop keeps taking numbers)"
    : s.takes ? `takes ${s.params.map((p) => p.name).join(" ")}` : "takes nothing";
  const gives = s.noReturn ? "doesn't return" : !s.outs ? "gives ?" : s.outs.length ? `gives ${s.outs.map(show).join(" · ")}` : "gives nothing";
  return `${takes} · ${gives}`;
}
