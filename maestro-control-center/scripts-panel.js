// The Script tab: edit a script in Pololu's Maestro scripting language, compile it as you type,
// open and save it as a file, upload it, and start it (from the beginning or a subroutine),
// stop, continue or step it while watching where it is.
//
// The Maestro stores only the compiled bytecode and can't send it back, so the source is kept
// in this browser per Maestro serial number (extras.js), the same place an imported settings
// file's script goes, so settings file exports include it. Whether the board holds the script
// in the editor is told by comparing SCRIPT_CRC with the compiled script's CRC.

import { compileScript } from "./script-compiler.js";
import { analyzeStack } from "./stack-analyzer.js";
import { listing, lineAt } from "./script-listing.js";
import { COMMANDS, KEYWORD_HELP } from "./script-commands.js";
import { loadExtras, saveExtras } from "./extras.js";
import { stopPlayback } from "./sequences-panel.js";
import { openFile, openDropped, adopt, saveFile, forgetFile, fileName, canSaveInPlace, hasUnsavedChanges } from "./script-file.js";
import { $, esc, hex, table, report, help, failed } from "./ui.js";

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
let compileTimer = null;
let shownWarnings = [];    // the compiler's and the stack column's, as listed under the editor
// Whether the stack column is shown: kept in this browser for every Maestro, and on if the
// browser won't keep it.
const STACK_KEY = "maestro-stack-column";
const stackOn = () => { try { return localStorage.getItem(STACK_KEY) !== "off"; } catch { return true; } };
const setStackOn = (on) => { try { localStorage.setItem(STACK_KEY, on ? "on" : "off"); } catch { /* not kept */ } };
// The fold above the stack column.
const STACK_ABOUT = "<ul class=\"note\">" + [
  "An <b>experimental static stack analysis</b>, worked out from the script without running it. It isn't " +
    "part of the script, it can be wrong or incomplete, and it doesn't replace trying the script on a board. " +
    "Turn it off with <b>Show static stack analysis</b>.",
  "Each line shows the commands it runs and what they're given, then <code>→</code> the stack it leaves, " +
    "bottom to top: <code>pwm(on time 2040, period 4080) → empty</code>.",
  "<code>empty</code>: the line used up every number. <code>#</code>: the line is only a comment. " +
    "<code>never runs</code>: the script can't get there, such as a second loop after one that never ends.",
  "Values are numbers, readings such as <code>pos(ch 2)</code>, and what was done to them, such as " +
    "<code>pos(ch 2) − 3968</code>. <code>?</code> is a value that can't be known. <code>…</code> is part " +
    "of a long value left out, or, at the start of a stack, numbers below it that can't be known.",
  "A subroutine's line says what it takes and gives. Its arguments are named <code>x</code>, or " +
    "<code>a b c</code> deepest first.",
  "<code>n1</code>, <code>n2</code>… are numbers that change, such as a loop counter, or one that depends on " +
    "which way an IF went. The line where one starts says what it is: " +
    "<code>(n1 starts as 3968, then n1 + 64 each pass)</code>.",
  "<code>ms</code> is a reading of the millisecond timer (<code>get_ms</code>): the time when that line runs. " +
    "With more than one reading they're <code>ms1</code>, <code>ms2</code>…, so <code>(ms3 − n1) > 10</code> " +
    "reads \"more than 10 ms since the time saved in n1\".",
  "End a line with <code>#: name</code> to name the value it leaves on top.",
  "⚠ marks a line that goes wrong only when the script runs: too few numbers for a command, more than the " +
    "stack holds, a loop that leaves the stack bigger or smaller each time round, IF and ELSE leaving " +
    "different numbers on the stack, POKE past the top of the stack, a subroutine that can return with " +
    "different numbers on the stack, or code that never runs. These are also listed under the editor.",
  "Hover over a line to see its full text, what its subroutine calls do, and the whole of any warning.",
].map((b) => `<li>${b}</li>`).join("") + "</ul>";
// The Maestro and editor text last shown, to notice when the editor gets a script from
// elsewhere (another Maestro, an imported settings file): the open file no longer applies.
let shownSerial = null, shownText = null;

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
  const commandHelp = groups.map(g => `<h4>${esc(g)}</h4>` + table(["Command", "Takes", "Gives", "What it does"],
    COMMANDS.filter(c => c.group === g).map(c => [
      insert(c.name.toLowerCase(), c.mini && !limits.mini) + (c.mini ? ' <span class="note">(Mini only)</span>' : ""),
      countedList(c.in), countedList(c.out ?? []), esc(c.text)]))).join("");
  const keywordHelp = table(["Keyword", "Takes", "What it does"],
    KEYWORD_HELP.map(k => [`<code>${esc(k.name)}</code>`, countedList(k.in), esc(k.text)]));

  // The top in two columns, the editor's and the stack column's: the About folds, then the file
  // buttons and the stack column's checkbox, then the editor and the stack column.
  return `<div id="script-editor" class="script-editor${stackOn() ? " with-stack" : ""}">` +
    '<div class="script-about">' + help("About scripts", '<p class="note">A script runs on the Maestro by itself, without this page. It is ' +
      "written in Pololu's Maestro scripting language, a stack language: numbers go on a stack and " +
      "commands take their arguments from it, so <code>4000 0 servo</code> sets channel 0's target to " +
      "4000 (1 ms). See <a href=\"https://www.pololu.com/docs/0J40/6\" target=\"_blank\" rel=\"noopener\">" +
      "section 6 of Pololu's user's guide</a> for the language and examples, and the command list below.</p>" +
      '<p class="note">The script compiles as you type. The <b>upload</b> button (the arrow into a tray) stops the running script, replaces ' +
      "the one on the Maestro and reinitializes it, which turns every servo and output off. To tell whether " +
      "the board holds the script in the editor, the page compares checksums (SCRIPT_CRC).</p>" +
      "<div class=\"callout\"><b>The Maestro doesn't keep your script, so save it to a file to keep it.</b> " +
      "Uploading stores only the compiled bytecode, which the Maestro can't send back, so the script " +
      "can't be read back off the board. Until you save " +
      "a file, the only copy is the one this browser keeps for this Maestro (by serial number): the " +
      "editor's latest text, which isn't necessarily what was last uploaded. It's lost if this site's data " +
      "is cleared, and another browser or computer doesn't see it.</div>" +
      '<p class="note"><b>Open file</b> and <b>Save</b> read and write plain-text script files (or drop a file ' +
      "on the editor). In Chrome and Edge, Save writes back to the file you opened or last saved, and " +
      "<b>Save as</b> picks a new one; elsewhere Save downloads the file. Ctrl+S (⌘S) in the editor saves. " +
      "The line next to the buttons says whether the editor has changes that aren't in a file.</p>" +
      '<p class="note">While <b>Show static stack analysis</b> is on, the gray column beside the editor shows ' +
      "what's on the stack after each line; <b>About stack tracing</b>, above it, explains it.</p>" +
      `<p class="note">This ${esc(maestro.model.name)} holds ${limits.maxBytes} bytes of script, ` +
      `${limits.stack} numbers on the stack and ${limits.callStack} nested subroutine calls.</p>`) + "</div>" +
    `<div class="stack-about">${help("About stack tracing", STACK_ABOUT)}</div>` +
    '<p class="button-row script-files"><button id="script-open" class="slim" title="Open a script file">Open file…</button> ' +
    '<button id="script-save" class="slim" title="Save the script to a file (Ctrl+S)">Save</button> ' +
    '<button id="script-save-as" class="slim" title="Save the script to a new file">Save as…</button> ' +
    '<span id="script-file" class="note"></span></p>' +
    `<p class="stack-toggle"><label class="note" title="Experimental static stack analysis: what's on the stack after each line, in gray beside the script (it isn't part of the script)">` +
    `<input type="checkbox" id="script-stack-on"${stackOn() ? " checked" : ""}> Show static stack analysis</label></p>` +
    // Lines don't wrap (wrap="off"), so each line of the stack column stays beside its line.
    `<textarea id="script-source" spellcheck="false" rows="18" wrap="off" aria-label="Script source" ` +
    `placeholder="${esc(EXAMPLE)}">${esc(source(maestro))}</textarea>` +
    '<div class="stack-column" aria-hidden="true"><div id="script-stack"><div id="script-stack-lines"></div></div></div></div>' +
    // What the editor's script compiles to, and whether the board holds it, right under it.
    '<p class="script-result" id="script-compile" role="status"></p>' +
    '<p class="script-result" id="script-board" role="status"></p><ul id="script-warnings"></ul>' +
    help("Commands (click one to insert it)", '<p class="note"><b>Takes</b> is how many numbers a command ' +
      "takes off the stack and what each one is, in the order you write them before the command: " +
      "<code>4000 0 servo</code> gives SERVO a target of 4000 and channel 0. <b>Gives</b> is what it " +
      "leaves on the stack for the next command.</p>" +
      keywordHelp + commandHelp) +
    '<p class="button-row">' +
    iconButton("script-upload", "Upload to Maestro: replace the Maestro's script with this one", ICONS.upload) + " " +
    '<span class="icon-group" role="group" aria-label="Run the script on the Maestro">' +
    iconButton("script-start", "Start: run the script from the place chosen beside these buttons", ICONS.run) +
    iconButton("script-stop", "Stop: pause the script where it is", ICONS.stop) +
    iconButton("script-continue", "Continue: run on from where the script is paused", ICONS.resume) +
    iconButton("script-step", "Step: run one instruction, then stop", ICONS.step) +
    '</span> <label>Start from <select id="script-sub" aria-label="Where Start begins"></select></label> ' +
    '<label>with <input type="number" id="script-param" min="-32768" max="32767" step="1" ' +
    'placeholder="nothing" aria-label="Number to put on the stack"> on the stack</label></p>' +
    // Drawn from the board's stored SCRIPT_DONE (read on every redraw); saved as soon as it changes.
    `<p><label title="Saved on the Maestro as soon as you change it. This reinitializes it, which turns servos and outputs off; turning it on also starts the script.">` +
    `<input type="checkbox" id="script-startup"${settings.scriptDone ? "" : " checked"}> ` +
    "Run the script when the Maestro starts up</label></p>" +
    '<h3>Running</h3><p id="script-state"></p>' +
    help("Listing (addresses and bytes)", '<pre id="script-listing" class="listing"></pre>');
}

export function wire(c) {
  ctx = c;
  const { maestro, save } = c;
  const box = $("script-source");
  if (maestro.serialNumber !== shownSerial || box.value !== shownText) forgetFile();
  shownSerial = maestro.serialNumber;
  shownText = box.value;

  box.oninput = () => {
    shownText = box.value;
    saveExtras(serial(), { ...loadExtras(serial()), script: box.value });
    showFile();
    clearTimeout(compileTimer);
    compileTimer = setTimeout(recompile, 200);
  };

  // ---- Files ----
  // A file read by openFile or openDropped replaces the editor and becomes the open file.
  const load = (result) => {
    if (!result) return;
    adopt(result);
    box.value = result.text;
    box.oninput();
    report(`opened ${result.name} (${result.text.length} characters)`, { ok: true });
  };
  $("script-open").onclick = async () => {
    if (!okToReplace(box)) return;
    try { load(await openFile()); } catch (e) { failed("opening")(e); }
  };
  const saveTo = (saveAs) => async () => {
    try {
      const done = await saveFile(box.value, { saveAs });
      if (done) report(`Script ${done}`, { ok: true });
      showFile();
    } catch (e) {
      failed("saving")(e);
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
    pending.catch(() => {});                                      // a failed read is reported below, or ignored if cancelled
    if (!okToReplace(box)) return;
    try { load(await pending); } catch (err) { failed("opening")(err); }
  };
  showFile();
  // The stack column scrolls with the editor, and can be turned off.
  box.onscroll = () => { $("script-stack").scrollTop = box.scrollTop; };
  $("script-stack-on").onchange = () => {
    setStackOn($("script-stack-on").checked);
    $("script-editor").classList.toggle("with-stack", stackOn());
    recompile();
  };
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
    return save(`script uploaded: ${program.bytecode.length} bytes, CRC 0x${hex(program.crc)}` +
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
      failed(describe.toLowerCase())(e);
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

// Whether the editor's script may be replaced: yes if it's saved in a file, otherwise ask.
const okToReplace = (box) => !hasUnsavedChanges(box.value) ||
  confirm(`Replace the script in the editor? ${fileName() ? `Changes to ${fileName()} haven't` : "It hasn't"} been saved to a file.`);

// The editor's script, for the Sequences tab's Copy all sequences to script.
export const editorScript = () => $("script-source")?.value ?? "";

// Put a script in the editor from the Sequences tab: replacing the one there (asking first if
// it has changes that aren't in a file), or added to its end. Returns whether it did.
export function putScript(text, { append = false } = {}) {
  const box = $("script-source");
  if (!box) return false;
  if (!append) {
    if (!okToReplace(box)) return false;
    forgetFile();                                       // the new script isn't the open file's
  }
  box.value = append && box.value.trim() ? `${box.value.trimEnd()}\n\n${text}` : text;
  box.oninput();
  return true;
}

// "2: target, channel" for a command's arguments or results, in stack order. "…" stands for
// numbers deeper in the stack that ROLL and POKE reach, so they aren't counted.
function countedList(names) {
  const named = names.filter(n => n !== "…"), deeper = names.includes("…");
  if (!named.length) return deeper ? "the stack, rearranged" : "none";
  return `${named.length}${deeper ? "+" : ""}: ` + named.map(n => `<code>${esc(n)}</code>`).join(", ") +
    (deeper ? ", and the stack below" : "");
}

// Which file the editor's script is from, and whether it has unsaved changes.
function showFile() {
  const el = $("script-file"), box = $("script-source");
  if (!el || !box) return;
  const unsaved = hasUnsavedChanges(box.value);
  // The board can't give the source back (About scripts says why), so flag text that's only here.
  el.innerHTML = fileName()
    ? `${esc(fileName())}${canSaveInPlace() ? "" : " (Save downloads a new copy)"}` +
      (unsaved ? ' · <span class="warn-text">⚠ Changes must be saved to keep them</span>' : " · saved")
    : box.value.trim() ? '<span class="warn-text">⚠ Script must be saved to keep it</span>' : "";
}

function recompile() {
  const box = $("script-source");
  if (!box) return;
  const { maestro, settings } = ctx;
  const limits = maestro.model.script;
  compiled = null;
  clearStack();
  showWarnings([]);
  const out = $("script-compile");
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
      out.innerHTML = (tooBig ? '<span class="bad">' : '<span class="note">') +
        `Compiled: ${n} of ${limits.maxBytes} bytes, ${compiled.subroutines.length} subroutine(s), CRC 0x${hex(compiled.crc)}` +
        (tooBig ? ". Too big for this Maestro." : ".") + "</span>";
      if (tooBig) compiled = null;
      else {
        const stackWarnings = showStack();
        showWarnings([...compiled.warnings, ...stackWarnings]);
      }
    } catch (e) {
      if (e.line === undefined) throw e;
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

// The warnings under the editor, in line order, each with a Show button (shownWarnings keeps
// them for the buttons).
function showWarnings(list) {
  shownWarnings = [...list].sort((a, b) => a.line - b.line);
  $("script-warnings").innerHTML = shownWarnings.map((w, i) =>
    `<li class="warn">Line ${w.line}: ${esc(w.message)} <button data-warning="${i}">Show</button></li>`).join("");
}

const clearStack = () => { $("script-stack-lines").innerHTML = ""; };

// The stack column for the editor's script, just compiled (nothing while it's turned off).
// Returns its warnings, for the list under the editor.
function showStack() {
  const lines = $("script-stack-lines");
  if (!stackOn()) return [];
  let result;
  try {
    result = analyzeStack(compiled, $("script-source").value);
  } catch (e) {
    console.error("stack column:", e);                  // the column is a help, not a reason to stop
    lines.innerHTML = '<div class="stack-line">(not available for this script)</div>';
    return [];
  }
  lines.innerHTML = result.lines.map((l) => l
    ? `<div class="stack-line${l.warn ? " warn" : ""}"${l.title ? ` title="${esc(l.title)}"` : ""}>${esc(l.text)}</div>`
    : '<div class="stack-line"></div>').join("");
  $("script-stack").scrollTop = $("script-source").scrollTop;
  return result.warnings;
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
  if (i !== undefined && shownWarnings[i]) select(shownWarnings[i].line, shownWarnings[i].column);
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

// Whether the Maestro holds the script in the editor.
function showBoard(settings) {
  const crc = `CRC 0x${hex(settings.scriptCrc)}`;
  $("script-board").innerHTML = !compiled ? `<span class="note">On the board: the Maestro's script has ${crc}.</span>`
    : ctx.maestro.hasScript(compiled) ? '<span class="note">The Maestro holds this script.</span>'
    : `<span class="note">The Maestro holds a different script (${crc}); upload to replace it.</span>`;
}

// ---- Live state ----

// The source line holding a bytecode address, if the board holds the editor's script.
const boardLineAt = (address) =>
  compiled && ctx.maestro.hasScript(compiled) ? lineAt(compiled, address) : null;

export function update({ vars }) {
  const el = $("script-state");
  if (!el || !ctx) return;
  const where = (address) => {
    const line = boardLineAt(address);
    return `0x${hex(address)}` + (line === null ? "" : typeof line === "number" ? ` (line ${line})` : ` (${line})`);
  };
  const errors = SCRIPT_ERRORS.filter(([bit]) => vars.errors & (1 << bit)).map(([, what]) => what);
  el.innerHTML = `<b>${vars.scriptDone ? "Stopped" : "Running"}</b> at ${esc(where(vars.programCounter))}. ` +
    `Stack (bottom to top): ${vars.stack.length ? esc(vars.stack.join(" ")) : "empty"}. ` +
    `Calls open: ${vars.callStack.length ? esc(vars.callStack.map(where).join(", ")) : "none"}.` +
    (errors.length ? ` <span class="bad">Script error: ${esc(errors.join("; "))}.</span>` : "");
}
