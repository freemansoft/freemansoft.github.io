// The Script tab: edit a script in Pololu's Maestro scripting language, compile it as you type,
// upload it, and start, stop, step or restart it while watching where it is.
//
// The Maestro stores only the compiled bytecode and can't send it back, so the source is kept
// in this browser per Maestro serial number (extras.js), the same place an imported settings
// file's script goes, so settings file exports include it. Whether the board holds the script
// in the editor is told by comparing SCRIPT_CRC with the compiled script's CRC.

import { compileScript } from "./script-compiler.js";
import { COMMANDS, KEYWORD_HELP, stackEffect } from "./script-commands.js";
import { loadExtras, saveExtras } from "./extras.js";
import { stopPlayback } from "./sequences-panel.js";
import { openFile, openDropped, saveFile, forgetFile, fileName, canSaveInPlace, hasUnsavedChanges } from "./script-file.js";
import { $, esc, table, report, help } from "./ui.js";

const EXAMPLE = `# Move servo 0 back and forth, once a second.
begin
  4000 0 servo   # 1 ms
  1000 delay
  8000 0 servo   # 2 ms
  1000 delay
repeat
`;

// Icons for the run buttons: 20×20 SVG paths drawn in the button's text color.
const ICONS = {
  upload: '<path d="M10 2l5 5.5h-3.2V13H8.2V7.5H5z"/><rect x="3" y="15" width="14" height="2.5" rx="1"/>',
  run: '<path d="M6 4l10 6-10 6z"/>',
  stop: '<rect x="5" y="5" width="10" height="10" rx="1"/>',
  step: '<path d="M4 4l8 6-8 6z"/><rect x="13" y="4" width="3" height="12" rx="1"/>',
  resume: '<rect x="4" y="4" width="3" height="12" rx="1"/><path d="M8.5 4l8 6-8 6z"/>',
};
// A button showing only an icon: the label is its tooltip and what screen readers announce.
const iconButton = (id, label, icon) =>
  `<button id="${id}" class="icon" title="${label}" aria-label="${label}">` +
  `<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="currentColor">${icon}</svg></button>`;

// Error bits the script sets (SDK): bit 6 stack, 7 call stack, 8 program counter.
const SCRIPT_ERRORS = [[6, "stack overflow or underflow"], [7, "call stack overflow or underflow"], [8, "program counter out of range"]];

let ctx = null;            // {maestro, settings, save}
let compiled = null;       // the editor's script, compiled, or null if it has an error
let compileError = null;   // the ScriptError, if any
let compileTimer = null;

const serial = () => ctx.maestro.serialNumber;
const source = (maestro) => loadExtras(maestro.serialNumber).script ?? "";

// ---- Drawing ----

export function render({ maestro, settings }) {
  const limits = maestro.model.script;
  const groups = [...new Set(COMMANDS.map(c => c.group))];
  // Each command is a button that inserts it at the cursor. Mini-only ones are disabled on a Micro.
  const insert = (word, disabled = false) =>
    `<button type="button" class="insert" data-insert="${esc(word)}"${disabled ? " disabled" : ""} ` +
    `title="Insert ${esc(word)} at the cursor">${esc(word)}</button>`;
  const commandHelp = groups.map(g => `<h4>${esc(g)}</h4>` + table(["Command", "Stack", "What it does"],
    COMMANDS.filter(c => c.group === g).map(c => [
      insert(c.name.toLowerCase(), c.mini && !limits.mini) + (c.mini ? ' <span class="note">(Mini only)</span>' : ""),
      `<code>${esc(stackEffect(c))}</code>`, esc(c.text)]))).join("");
  const keywordHelp = table(["Keyword", "Takes", "What it does"],
    KEYWORD_HELP.map(k => [`<code>${esc(k.name)}</code>`, k.in.length ? `<code>${esc(k.in.join(" "))}</code>` : "", esc(k.text)]));

  return "<h3>Script</h3>" +
    help("About scripts", '<p class="note">A script runs on the Maestro by itself, without this page. It is ' +
      "written in Pololu's Maestro scripting language, a stack language: numbers go on a stack and " +
      "commands take their arguments from it, so <code>4000 0 servo</code> sets channel 0's target to " +
      "4000 (1 ms). See <a href=\"https://www.pololu.com/docs/0J40/6\" target=\"_blank\" rel=\"noopener\">" +
      "section 6 of Pololu's user's guide</a> for the language and examples, and the command list below.</p>" +
      '<p class="note">The script compiles as you type. The <b>upload</b> button (the arrow into a tray) stops the running script, replaces ' +
      "the one on the Maestro and reinitializes it, which turns every servo and output off.</p>" +
      '<p class="note"><b>Save your script to a file to keep it.</b> The Maestro stores only the compiled ' +
      "bytecode and can't send it back, so the source can't be recovered from the board. Until you save " +
      "a file, the only copy is the one this browser keeps for this Maestro (by serial number): the " +
      "editor's latest text, which isn't necessarily what was last uploaded. It's lost if this site's data " +
      "is cleared, and another browser or computer doesn't see it. To tell whether the board holds the " +
      "script in the editor, the page compares checksums (SCRIPT_CRC).</p>" +
      '<p class="note"><b>Open file</b> and <b>Save</b> read and write plain-text script files (or drop a file ' +
      "on the editor). In Chrome and Edge, Save writes back to the file you opened or last saved, and " +
      "<b>Save as</b> picks a new one; elsewhere Save downloads the file. Ctrl+S (⌘S) in the editor saves. " +
      "The line next to the buttons says whether the editor has changes that aren't in a file.</p>" +
      `<p class="note">This ${esc(maestro.model.name)} holds ${limits.maxBytes} bytes of script, ` +
      `${limits.stackSize} numbers on the stack and ${limits.callStackSize} nested subroutine calls.</p>`) +
    '<p class="button-row"><button id="script-open" title="Open a script file">Open file…</button> ' +
    '<button id="script-save" title="Save the script to a file (Ctrl+S)">Save</button> ' +
    '<button id="script-save-as" title="Save the script to a new file">Save as…</button> ' +
    '<span id="script-file" class="note"></span></p>' +
    `<textarea id="script-source" spellcheck="false" rows="18" aria-label="Script source" ` +
    `placeholder="${esc(EXAMPLE)}">${esc(source(maestro))}</textarea>` +
    help("Commands (click one to insert it)", '<p class="note">Stack effects read <code>in → out</code>, top of ' +
      "the stack last: <code>target channel → –</code> means push the target, then the channel.</p>" +
      keywordHelp + commandHelp) +
    '<p id="script-compile" role="status"></p><ul id="script-warnings"></ul>' +
    '<p id="script-board"></p>' +
    '<p class="button-row">' +
    iconButton("script-upload", "Upload to Maestro: replace the Maestro's script with this one", ICONS.upload) + " " +
    '<span class="icon-group" role="group" aria-label="Run the script on the Maestro">' +
    iconButton("script-start", "Start: run the script from the place chosen beside these buttons", ICONS.run) +
    iconButton("script-stop", "Stop: pause the script where it is", ICONS.stop) +
    iconButton("script-continue", "Continue: run on from where the script is paused", ICONS.resume) +
    iconButton("script-step", "Step: run one instruction, then stop", ICONS.step) +
    '</span> <label>Start from <select id="script-sub" aria-label="Where Start begins"></select></label> ' +
    '<label id="script-param-label">with <input type="number" id="script-param" min="-32768" max="32767" step="1" ' +
    'placeholder="nothing" aria-label="Number to put on the stack"> on the stack</label></p>' +
    '<p id="script-upload-warn" class="warn-text" role="status"></p>' +
    // Drawn from the board's stored SCRIPT_DONE (read on every redraw); saved as soon as it changes.
    `<p><label title="Saved on the Maestro as soon as you change it (this reinitializes it, which turns servos and outputs off)">` +
    `<input type="checkbox" id="script-startup"${settings.scriptDone ? "" : " checked"}> ` +
    "Run the script when the Maestro starts up</label></p>" +
    '<h3>Running</h3><p id="script-state"></p>' +
    help("Listing (addresses and bytes)", '<pre id="script-listing" class="listing"></pre>');
}

export function wire(c) {
  ctx = c;
  const { maestro, save } = c;
  const box = $("script-source");

  box.oninput = () => {
    saveExtras(serial(), { ...loadExtras(serial()), script: box.value });
    showFile();
    clearTimeout(compileTimer);
    compileTimer = setTimeout(recompile, 200);
  };

  // ---- Files ----
  const load = (result) => {
    if (!result) return;
    box.value = result.text;
    box.oninput();
    report(`opened ${result.name} (${result.text.length} characters)`, { ok: true });
  };
  const okToReplace = () => !hasUnsavedChanges(box.value) ||
    confirm(`Replace the script in the editor? ${fileName() ? `Changes to ${fileName()} haven't` : "It hasn't"} been saved to a file.`);
  $("script-open").onclick = async () => {
    if (!okToReplace()) return;
    try { load(await openFile()); } catch (e) { report(`opening failed: ${e.message ?? e}`, { error: true }); }
  };
  const saveTo = (saveAs) => async () => {
    try {
      const done = await saveFile(box.value, { saveAs });
      if (done) report(`Script ${done}`, { ok: true });
      showFile();
    } catch (e) {
      report(`saving failed: ${e.message ?? e}`, { error: true });
    }
  };
  $("script-save").onclick = saveTo(false);
  $("script-save-as").onclick = saveTo(true);
  box.ondragover = (e) => {
    if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); box.classList.add("drop"); }
  };
  box.ondragleave = () => box.classList.remove("drop");
  box.ondrop = async (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;   // dropped text is inserted as usual
    e.preventDefault();
    box.classList.remove("drop");
    const pending = openDropped(e.dataTransfer);                  // read before the drop's data goes away
    if (!okToReplace()) return;
    try { load(await pending); } catch (err) { report(`opening failed: ${err.message ?? err}`, { error: true }); }
  };
  showFile();
  // Keep Tab as indentation inside the editor; Esc then Tab moves on, as in many code editors.
  let escaped = false;
  box.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      $("script-save").click();
      return;
    }
    if (e.key === "Escape") { escaped = true; return; }
    if (e.key === "Tab" && !escaped && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      box.setRangeText("  ", box.selectionStart, box.selectionEnd, "end");
      box.oninput();
    }
    escaped = false;
  };

  $("script-upload").onclick = () => {
    if (!compiled) return report("The script has an error; fix it before uploading.", { error: true });
    const program = compiled;
    const unsaved = hasUnsavedChanges(box.value);
    stopPlayback();
    return save(`script uploaded: ${program.bytecode.length} bytes, CRC 0x${hex4(program.crc)}` +
      (!unsaved ? "" : fileName()
        ? `. The changes aren't saved to ${fileName()}, and the Maestro can't give the script back: Save to keep them.`
        : ". It isn't saved to a file, and the Maestro can't give it back: Save to keep it."), null,
      () => maestro.uploadScript(program));
  };
  const command = (describe, fn) => async () => {
    try {
      await fn();
      report(describe, { ok: true });
    } catch (e) {
      report(`${describe.toLowerCase()} failed: ${e.message ?? e}`, { error: true });
    }
  };
  $("script-stop").onclick = command("Script stopped", () => maestro.stopScript());
  $("script-continue").onclick = command("Script continuing", () => { stopPlayback(); return maestro.startScript(); });
  $("script-step").onclick = command("Script stepped one instruction", () => maestro.stepScript());
  // Start: from the beginning, or from the chosen subroutine, with the number (if any) on the stack.
  $("script-start").onclick = () => {
    const sub = $("script-sub").value, param = $("script-param").value;
    if (sub === "") return command("Script started from the beginning", () => { stopPlayback(); return maestro.restartScript(); })();
    // Subroutine numbers come from the editor's script; on another script they'd mean other code.
    if (!compiled || !maestro.hasScript(compiled))
      return report("The Maestro holds a different script, so its subroutine numbers may not match: upload this one first.", { error: true });
    const p = param === "" ? null : Math.round(+param);
    const name = $("script-sub").selectedOptions[0].textContent;
    return command(`Script started at subroutine ${name}${p === null ? "" : ` with ${p} on the stack`}`,
      () => { stopPlayback(); return maestro.restartScript(+sub, p); })();
  };
  // A number can go on the stack only when starting at a subroutine.
  $("script-sub").onchange = () => { $("script-param").disabled = $("script-sub").value === ""; };
  $("script-startup").onchange = () => {
    const runs = $("script-startup").checked;
    return save(`script ${runs ? "set to run" : "set not to run"} at startup`, null, () => maestro.saveScriptRunsAtStartup(runs));
  };

  recompile();
}

const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, "0");

// Which file the editor's script is from, and whether it has unsaved changes.
function showFile() {
  const el = $("script-file"), box = $("script-source");
  if (!el || !box) return;
  const unsaved = hasUnsavedChanges(box.value);
  el.innerHTML = fileName()
    ? `${esc(fileName())}${canSaveInPlace() ? "" : " (Save downloads a new copy)"}` +
      (unsaved ? ' · <span class="warn-text">unsaved changes</span>' : " · saved")
    : box.value.trim() ? '<span class="warn-text">Not saved to a file</span>' : "";
  // Beside the upload button: the board can't give the source back, so say when it's only here.
  const warn = $("script-upload-warn");
  if (warn) warn.textContent = unsaved
    ? (fileName() ? `⚠ Changes not saved to ${fileName()}` : "⚠ Not saved to a file") +
      ": the Maestro can't give a script back, so save it to keep it."
    : "";
}

function recompile() {
  const box = $("script-source");
  if (!box) return;
  const { maestro, settings } = ctx;
  const limits = maestro.model.script;
  compiled = null;
  compileError = null;
  const out = $("script-compile"), warnings = $("script-warnings");
  warnings.innerHTML = "";
  if (!box.value.trim()) {
    out.innerHTML = '<span class="note">Empty. Type a script, or start from the example shown in the box.</span> ' +
      '<button id="script-example">Use the example</button>';
    $("script-example").onclick = () => {
      forgetFile();
      box.value = EXAMPLE;
      box.oninput();
      box.focus();
    };
  } else {
    try {
      compiled = compileScript(box.value, { mini: limits.mini });
      const n = compiled.bytecode.length, tooBig = n > limits.maxBytes;
      out.innerHTML = (tooBig ? '<span class="bad">' : '<span class="ok-text">') +
        `Compiled: ${n} of ${limits.maxBytes} bytes, ${compiled.subroutines.length} subroutine(s), CRC 0x${hex4(compiled.crc)}` +
        (tooBig ? ". Too big for this Maestro." : ".") + "</span>";
      if (tooBig) compiled = null;
      else warnings.innerHTML = compiledWarnings();
    } catch (e) {
      if (e.line === undefined) throw e;
      compileError = e;
      out.innerHTML = `<span class="bad">${esc(e.message)}</span> <button id="script-goto">Show</button>`;
      $("script-goto").onclick = () => select(e.line, e.column);
    }
  }
  $("script-upload").disabled = !compiled;
  // Keep the chosen subroutine across recompiles while it still exists.
  const chosen = $("script-sub").value;
  const subs = (compiled?.subroutines ?? []).filter(s => s.number < 128);
  $("script-sub").innerHTML = '<option value="">the beginning</option>' +
    subs.map(s => `<option value="${s.number}">${s.number}: ${esc(s.name.toLowerCase())}</option>`).join("");
  if (subs.some(s => String(s.number) === chosen)) $("script-sub").value = chosen;
  $("script-param").disabled = $("script-sub").value === "";
  $("script-listing").textContent = compiled ? listing(box.value, compiled) : "";
  showBoard(settings);
}

function compiledWarnings() {
  return compiled.warnings.map((w, i) =>
    `<li class="warn">Line ${w.line}: ${esc(w.message)} <button data-warning="${i}">Show</button></li>`).join("");
}

// Put the cursor at a line and column and scroll it into view.
function select(line, column) {
  const box = $("script-source"), lines = box.value.split("\n");
  let at = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) at += lines[i].length + 1;
  at += Math.max(0, column - 1);
  box.focus();
  box.setSelectionRange(at, at + (lines[line - 1]?.slice(column - 1).match(/^[^ \t]*/)?.[0].length ?? 0));
  const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || 18;
  box.scrollTop = Math.max(0, (line - 3) * lineHeight);
}

document.addEventListener("click", (e) => {
  const i = e.target.dataset?.warning;
  if (i !== undefined && compiled?.warnings[i]) select(compiled.warnings[i].line, compiled.warnings[i].column);
  const word = e.target.dataset?.insert;
  if (word !== undefined) insertWord(word);
});

// Insert a command at the cursor, with a space on each side where needed.
function insertWord(word) {
  const box = $("script-source");
  if (!box) return;
  const start = box.selectionStart, end = box.selectionEnd, text = box.value;
  const before = start > 0 && !/\s/.test(text[start - 1]) ? " " : "";
  const after = end < text.length && !/\s/.test(text[end]) ? " " : "";
  box.focus();
  box.setRangeText(before + word + after, start, end, "end");
  box.oninput();
}

// Pololu-style listing: address, bytes, source line.
function listing(text, program) {
  const lines = text.split("\n");
  const byLine = new Map();
  for (const [line, at, len] of program.lines) {
    const e = byLine.get(line) ?? { at, bytes: [] };
    e.bytes.push(...program.bytecode.slice(at, at + len));
    byLine.set(line, e);
  }
  let next = 0;
  const rows = lines.map((src, i) => {
    const e = byLine.get(i + 1);
    if (e) next = e.at + e.bytes.length;
    const bytes = e ? [...e.bytes].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join("") : "";
    return `${hex4(e ? e.at : next)}: ${bytes.padEnd(16)} -- ${src.replace(/\r$/, "")}`;
  });
  const subs = program.subroutines.map(s =>
    `${(s.number < 128 ? (0x80 + s.number).toString(16).toUpperCase() : "CALL").padEnd(6)}${hex4(s.address).padEnd(9)}${s.name}`);
  return rows.join("\n") + (subs.length ? "\n\nSubroutines:\nOp    Address  Name\n" + subs.join("\n") : "");
}

// Whether the Maestro holds the script in the editor.
function showBoard(settings) {
  const el = $("script-board");
  if (!el) return;
  const board = `the Maestro's script has CRC 0x${hex4(settings.scriptCrc)}`;
  el.innerHTML = !compiled ? `<span class="note">On the board: ${board}.</span>`
    : ctx.maestro.hasScript(compiled) ? '<span class="ok-text">The Maestro holds this script.</span>'
    : `<span class="note">The Maestro holds a different script (${board}); upload to replace it.</span>`;
}

// ---- Live state ----

// The source line holding a bytecode address, if the board holds the editor's script.
function lineAt(address) {
  if (!compiled || !ctx.maestro.hasScript(compiled)) return null;
  const hit = compiled.lines.find(([, at, len]) => address >= at && address < at + len);
  if (hit) return hit[0];
  return address === compiled.bytecode.length ? "end (QUIT)" : null;
}

export function update({ vars }) {
  const el = $("script-state");
  if (!el || !ctx) return;
  const where = (address) => {
    const line = lineAt(address);
    return `0x${hex4(address)}` + (line === null ? "" : typeof line === "number" ? ` (line ${line})` : ` (${line})`);
  };
  const errors = SCRIPT_ERRORS.filter(([bit]) => vars.errors & (1 << bit)).map(([, what]) => what);
  el.innerHTML = `<b>${vars.scriptDone ? "Stopped" : "Running"}</b> at ${esc(where(vars.programCounter))}. ` +
    `Stack (bottom to top): ${vars.stack.length ? esc(vars.stack.join(" ")) : "empty"}. ` +
    `Calls open: ${vars.callStack.length ? esc(vars.callStack.map(where).join(", ")) : "none"}.` +
    (errors.length ? ` <span class="bad">Script error: ${esc(errors.join("; "))}.</span>` : "");
}
