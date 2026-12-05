// Reading a compiled script back against its source, for the Script tab: a Pololu-style
// listing, and which source line holds a bytecode address. No USB or page code here.
// program is a result of compileScript (script-compiler.js).

import { hex } from "./ui.js";

// Address, bytes and source line for every line of text, then the subroutines.
export function listing(text, program) {
  const byLine = new Map();
  for (const [line, at, len] of program.lines) {
    const e = byLine.get(line) ?? { at, bytes: [] };
    e.bytes.push(...program.bytecode.slice(at, at + len));
    byLine.set(line, e);
  }
  let next = 0;
  const rows = text.split("\n").map((src, i) => {
    const e = byLine.get(i + 1);
    if (e) next = e.at + e.bytes.length;
    const bytes = e ? e.bytes.map((b) => hex(b, 2)).join("") : "";
    return `${hex(e ? e.at : next)}: ${bytes.padEnd(16)} -- ${src.replace(/\r$/, "")}`;
  });
  const subs = program.subroutines.map((s) =>
    `${(s.number < 128 ? hex(s.opcode, 2) : "CALL").padEnd(6)}${hex(s.address).padEnd(9)}${s.name}`);
  return rows.join("\n") + (subs.length ? "\n\nSubroutines:\nOp    Address  Name\n" + subs.join("\n") : "");
}

// The source line (1-based) holding a bytecode address, "end (QUIT)" for the QUIT the upload
// adds just past the code, or null.
export function lineAt(program, address) {
  const hit = program.lines.find(([, at, len]) => address >= at && address < at + len);
  if (hit) return hit[0];
  return address === program.bytecode.length ? "end (QUIT)" : null;
}
