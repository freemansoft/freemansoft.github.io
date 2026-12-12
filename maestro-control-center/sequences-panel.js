// The Sequences tab: Control Center-style sequences, edited here and played from this page.
// A frame holds one target per channel and a duration; playing sends each frame's targets,
// then waits its duration, so playback stops with this page. To run on the Maestro by itself, a
// sequence is copied to the Script tab as a script (sequence-script.js), looped or as
// subroutines, as Control Center's Copy Sequence to Script buttons do.
//
// Sequences are kept in this browser per Maestro serial number (extras.js), the same place an
// imported settings file's sequences go, so settings file exports include them.

import { targetLimits, clamp, isOutputHigh, isServoMode } from "./maestro.js";
import { $, esc, table, log, report, download, help, failed, detectBaudWarning, wireNumberBox } from "./ui.js";
import { loadExtras, saveExtras } from "./extras.js";
import { SequencePlayer } from "./sequence-player.js";
import { loopedScript, sequenceSubroutines, sentTarget } from "./sequence-script.js";
import { editorScript, putScript } from "./scripts-panel.js";
import {
  parseSequencesFile, serializeSequencesFile, fitToChannels, uniqueName, MAX_DURATION, DEFAULT_DURATION,
  framesToText, framesFromText,
} from "./sequence-file.js";

let ctx = null;          // {maestro, settings}
let vars = null;         // the latest status read, for "Add current as frame"
let sequences = [];      // this Maestro's sequences
let selected = 0;        // index of the sequence shown
let playingFrame = -1;   // index of the frame being played, or -1
let loop = false;        // the Loop box, kept across redraws
let pendingLoad = null;  // a loaded file waiting for Replace or Add: {file, sequences, notes}

// ---- Storing ----

const serial = () => ctx.maestro.serialNumber;
function store() {
  saveExtras(serial(), { ...loadExtras(serial()), sequences });
}
const current = () => sequences[selected];

// ---- Sending targets ----

// Each channel's target as sentTarget gives it (Input channels skipped, 0 off, others held to the
// channel's min and max), the same as a script made from the sequence sends.
function sendFrame(targets) {
  const sends = [];
  targets.forEach((t, ch) => {
    const q = sentTarget(ctx.settings.channels[ch], t);
    if (q !== null) sends.push(ctx.maestro.setTargetSoon(ch, q));
  });
  return Promise.all(sends);
}

// The Maestro's current targets, one per channel (0 for Input channels), with servo values
// kept inside their limits.
const currentTargets = () => ctx.settings.channels.map(c => c.mode === "Input" ? 0 : limitServo(c, vars.channels[c.ch].target));

// A servo target kept inside the channel's stored min and max: below min becomes min, above
// max becomes max. 0 is left alone: it means off. Other modes are left alone.
function limitServo(c, target) {
  if (!isServoMode(c.mode) || target === 0) return target;
  const [lo, hi] = targetLimits(c);
  return clamp(target, lo, hi);
}

// Apply limitServo to every frame of these sequences, adding a note for each value changed.
// Frames can be outside the limits when they come from a file, or were saved before a
// servo's min or max was changed.
function fitToLimits(list, notes = []) {
  for (const s of list) for (const f of s.frames) for (const c of ctx.settings.channels) {
    const t = f.targets[c.ch], v = limitServo(c, t);
    if (v === t) continue;
    notes.push(`"${s.name}", ${f.name}, channel ${c.ch}: ${t / 4} µs is ${v > t ? "below the min" : "above the max"}, ` +
      `so it is now ${v / 4} µs.`);
    f.targets[c.ch] = v;
  }
  return notes;
}

const player = new SequencePlayer({
  send: sendFrame,
  onFrame: (i) => { playingFrame = i; showPlaying(); },
  onEnd: (reason, error) => {
    const name = current()?.name ?? "the sequence";
    playingFrame = -1;
    if (reason === "failed") failed(`playing "${name}"`)(error);
    else if (reason === "done") report(`Finished playing "${name}".`, { ok: true });
    else report(`Stopped "${name}". Each channel stays at its last target.`);
    if ($("seq-root")) draw();
    showPlaying();
  },
});

// Stop playback (before a save, a disconnect or an unplug).
export function stopPlayback() { player.stop(); }

// Mark the frame being played, and show on the tab that a sequence is playing, so it's
// noticed from the other tabs.
function showPlaying() {
  document.querySelectorAll("#seq-frames tr[data-frame]").forEach(tr =>
    tr.classList.toggle("playing", +tr.dataset.frame === playingFrame));
  const tab = $("tab-sequences");
  if (tab) tab.classList.toggle("is-playing", player.playing);
  const now = $("seq-now");
  if (now) now.textContent = player.playing && playingFrame >= 0
    ? `Playing frame ${playingFrame + 1} of ${current().frames.length}: ${current().frames[playingFrame].name}` : "";
}

// ---- Drawing ----

export function render({ settings }) {
  // Folded like the other help, but opens onto the same yellow note rather than a white panel.
  return detectBaudWarning(settings) + '<details class="help callout-help"><summary>About sequences</summary>' +
    '<div class="callout"><b>Sequences play from this computer, not on the Maestro.</b> As in Pololu\'s ' +
    "Control Center, this page sends each frame's targets over USB and times the frames itself. " +
    "Playback stops if you close or reload this page, disconnect, unplug the Maestro or the computer " +
    "sleeps, and the Maestro won't play a sequence when it starts up. To run a sequence on the Maestro " +
    "by itself, copy it to a script (below) and upload that.</div></details>" +
    help("How to make a sequence",
      '<p class="note">Set the servos and outputs with the sliders and buttons on the <b>Status</b> tab, then ' +
      "click <b>Add current as frame</b>: it adds the Maestro's current targets as a new frame at the end. " +
      "Repeat for each position, and set each frame's <b>Duration</b>: how long to wait after sending it.</p>" +
      '<p class="note">In a frame, a servo\'s value is its position in µs, between the channel\'s stored min ' +
      "and max (shown in the column heading), or 0 for off. A value outside that range is set to the nearest " +
      "limit. An output is low (0) or high (1). Input channels are not sent.</p>" +
      '<p class="note"><b>Go</b> sends one frame now; <b>Use current</b> replaces a frame\'s targets with the ' +
      "Maestro's current ones; the arrows reorder frames. <b>Play</b> sends each frame in turn, once or in a " +
      "loop, and <b>Stop</b> leaves each channel at its last target.</p>" +
      '<p class="note"><b>Copy frames</b> puts this sequence\'s frames on the clipboard as Control Center does: ' +
      "one line per frame, with its name, its duration in ms and each channel's target in quarter-µs " +
      "(6000 = 1500 µs; 0 is off), separated by tabs. Paste that into a spreadsheet to edit the frames, " +
      "copy the rows back, and use <b>Paste frames</b>, here or in another sequence; frames copied in " +
      "Control Center paste here too. If the sequence has frames, you choose whether the pasted ones " +
      "replace them or go after them.</p>" +
      '<p class="note"><b>Copy sequence to script</b> replaces the Script tab\'s script with one that plays ' +
      "this sequence over and over: upload it there, and tick <b>Run the script when the Maestro starts up</b> " +
      "to play it without a computer. <b>Copy all sequences to script</b> adds one subroutine per sequence, " +
      "each playing it once, to the end of the Script tab's script, for the script's own code to call, for " +
      "example when a button on an input is pressed (<code>0 get_position 500 less_than if Wave endif</code>), " +
      "or to start with <b>Start from</b>. A script sends what playing here sends; speed and acceleration " +
      "come from the channel settings.</p>" +
      '<p class="note">Sequences are kept in this browser for this Maestro. <b>Save sequences to file</b> and ' +
      "<b>Load sequences from file</b> move them between browsers and computers; loading also takes the " +
      "sequences from a Control Center settings file, and settings file exports include them.</p>") +
    '<div id="seq-root"></div>';
}

export function wire(c) {
  ctx = c;
  vars = c.vars;
  sequences = fitToChannels(structuredClone(loadExtras(serial()).sequences ?? []), c.settings.channels.length);
  selected = clamp(selected, 0, Math.max(0, sequences.length - 1));
  const notes = fitToLimits(sequences);
  if (notes.length) {
    store();
    for (const n of notes) log(n);
    report(`${notes.length} sequence servo value(s) were outside the channel's min or max and were set to ` +
      "the limit; see the log.");
  }
  draw();
}

export function update(c) { vars = c.vars; }

function channelHeader(c, names) {
  return `Ch ${c.ch}` + (names[c.ch] ? ` <span class="channel-name">${esc(names[c.ch])}</span>` : "") +
    `<br><span class="channel-name">${esc(c.mode)}${isServoMode(c.mode) ? `<br>${targetLimits(c).map(q => q / 4).join("–")} µs` : ""}</span>`;
}

// One frame's cell for a channel: µs for a Servo (0 = off), low/high for an Output, and the
// stored value, not editable, for an Input.
function targetCell(c, f, i) {
  const t = f.targets[c.ch], id = `seq-t${i}-${c.ch}`;
  const label = `Frame ${i + 1} channel ${c.ch}`;
  if (c.mode === "Output")
    return `<select id="${id}" aria-label="${label}">` +
      `<option value="low"${isOutputHigh(t) ? "" : " selected"}>low (0)</option>` +
      `<option value="high"${isOutputHigh(t) ? " selected" : ""}>high (1)</option></select>`;
  if (c.mode === "Input") return `<span class="channel-name" title="Input channel: not sent">input</span>`;
  // min is 0 so that off can be typed; anything between 0 and the channel's min becomes the min.
  const [lo, hi] = targetLimits(c), range = `${lo / 4}–${hi / 4} µs, or 0 for off`;
  return `<input type="number" class="target" id="${id}" min="0" max="${hi / 4}" step="0.25" value="${t / 4}" ` +
    `title="${range}" aria-label="${label} target (${range})">`;
}

function draw() {
  const root = $("seq-root");
  if (!root) return;
  const seq = current(), channels = ctx.settings.channels;
  const names = loadExtras(serial()).names ?? [];
  let html = '<div class="seq-bar">';
  html += sequences.length
    ? '<label>Sequence <select id="seq-select">' + sequences.map((s, i) =>
        `<option value="${i}"${i === selected ? " selected" : ""}>${esc(s.name)}</option>`).join("") + "</select></label> " +
      `<label>Name <input type="text" id="seq-name" value="${esc(seq.name)}" aria-label="Sequence name"></label> `
    : "<span>No sequences yet.</span> ";
  html += '<button id="seq-new" class="slim">New sequence</button> ' +
    (sequences.length ? '<button id="seq-delete" class="slim">Delete sequence</button>' : "") + "</div>";

  html += '<div class="seq-bar"><button id="seq-save-file" class="slim"' + (sequences.length ? "" : " disabled") +
    ">Save sequences to file</button> " +
    '<label class="file-pick">Load sequences from file <input type="file" id="seq-load-file" ' +
    'accept=".xml,.txt,text/xml,text/plain"></label></div><div id="seq-load-choice"></div>';

  // To the Script tab, as Control Center's Copy Sequence to Script and Copy all Sequences to Script.
  html += '<div class="seq-bar"><button id="seq-to-script" class="slim" title="Replace the Script tab\'s script with one ' +
    `that plays this sequence over and over"${seq?.frames.length ? "" : " disabled"}>Copy sequence to script</button> ` +
    '<button id="seq-all-to-script" class="slim" title="Add a subroutine for each sequence, playing it once, to the end ' +
    `of the Script tab's script"${sequences.length ? "" : " disabled"}>Copy all sequences to script</button></div>`;

  if (seq) {
    html += '<div class="seq-bar seq-player"><button id="seq-play" class="slim">Play</button> ' +
      `<label><input type="checkbox" id="seq-loop"${loop ? " checked" : ""}> Loop</label> ` +
      '<button id="seq-stop" class="slim">Stop</button> <span id="seq-now" aria-live="polite"></span></div>';
    html += seq.frames.length
      ? table(["#", "Frame", "Duration<br>(ms)", ...channels.map(c => channelHeader(c, names)), ""], seq.frames.map((f, i) => [
          i + 1,
          `<input type="text" id="seq-fname${i}" value="${esc(f.name)}" aria-label="Frame ${i + 1} name">`,
          `<input type="number" id="seq-dur${i}" min="0" max="${MAX_DURATION}" step="1" value="${f.duration}" aria-label="Frame ${i + 1} duration (ms)">`,
          ...channels.map(c => targetCell(c, f, i)),
          `<button class="small" id="seq-go${i}" title="Send this frame's targets now">Go</button> ` +
          `<button class="small" id="seq-cur${i}" title="Replace this frame's targets with the Maestro's current targets">Use current</button> ` +
          `<button class="small" id="seq-up${i}" aria-label="Move frame ${i + 1} up"${i ? "" : " disabled"}>↑</button> ` +
          `<button class="small" id="seq-down${i}" aria-label="Move frame ${i + 1} down"${i < seq.frames.length - 1 ? "" : " disabled"}>↓</button> ` +
          `<button class="small" id="seq-del${i}" aria-label="Delete frame ${i + 1}">Delete</button>`,
        ]), { id: "seq-frames" })
      : "<p>This sequence has no frames.</p>";
    html += '<div class="button-row"><button id="seq-add" class="slim" title="Add the Maestro\'s current targets as a new frame ' +
      'at the end">Add current as frame</button> ' +
      '<button id="seq-copy-frames" class="slim" title="Copy this sequence\'s frames as tab-separated text, as Control Center ' +
      `does, to paste into a spreadsheet or another sequence"${seq.frames.length ? "" : " disabled"}>Copy frames</button> ` +
      '<button id="seq-paste-frames" class="slim" title="Paste frames copied here, from Control Center or from a ' +
      'spreadsheet">Paste frames</button></div><div id="seq-paste"></div>';
  }
  root.innerHTML = html;
  // Mark the rows so the playing frame can be highlighted without redrawing.
  document.querySelectorAll("#seq-frames tr").forEach((tr, r) => { if (r) tr.dataset.frame = r - 1; });
  wireControls();
  showPlaying();
}

// ---- Editing ----

function wireControls() {
  const seq = current();
  const changed = () => { store(); draw(); };

  $("seq-new").onclick = () => {
    sequences.push({ name: uniqueName(`Sequence ${sequences.length + 1}`, sequences.map(s => s.name)), frames: [] });
    selected = sequences.length - 1;
    changed();
  };
  wireLoadAndSave();
  wireCopyToScript();
  if (!seq) return;

  $("seq-select").onchange = (e) => { selected = +e.target.value; draw(); };
  $("seq-name").onchange = (e) => {
    const name = e.target.value.trim();
    if (!name) { e.target.value = seq.name; return; }
    seq.name = uniqueName(name, sequences.filter(s => s !== seq).map(s => s.name));
    changed();
  };
  // Deleting a whole sequence asks once more, in the button itself.
  const del = $("seq-delete");
  del.onclick = () => {
    if (del.dataset.confirm) {
      sequences.splice(selected, 1);
      selected = Math.max(0, selected - 1);
      report(`Deleted sequence "${seq.name}".`);
      return changed();
    }
    del.dataset.confirm = "1";
    del.textContent = `Delete "${seq.name}"? Click again`;
    setTimeout(() => { if (del.isConnected) { delete del.dataset.confirm; del.textContent = "Delete sequence"; } }, 4000);
  };

  $("seq-add").onclick = () => {
    if (!vars) return report("No status read yet; try again in a moment.", { error: true });
    seq.frames.push({ name: uniqueName(`Frame ${seq.frames.length + 1}`, seq.frames.map(f => f.name)),
      duration: DEFAULT_DURATION, targets: currentTargets() });
    changed();
  };

  wireCopyAndPaste(seq);

  $("seq-loop").onchange = (e) => { loop = e.target.checked; };
  $("seq-play").onclick = () => {
    try {
      player.play(seq.frames, { loop });
    } catch (e) {
      return report(`"${seq.name}" can't play: ${e.message}`, { error: true });
    }
    report(`Playing "${seq.name}" from this computer${loop ? " in a loop" : ""}. ` +
      "Keep this page open and connected.", { ok: true });
    draw();
  };
  $("seq-stop").onclick = () => player.stop();

  seq.frames.forEach((f, i) => {
    $(`seq-fname${i}`).onchange = (e) => {
      f.name = e.target.value.trim() || f.name;
      e.target.value = f.name;
      store();
    };
    wireNumberBox($(`seq-dur${i}`), { fit: (v) => Math.round(clamp(v, 0, MAX_DURATION)),
      what: `frame ${i + 1} duration`, onSet: (v) => { f.duration = v; store(); } });
    for (const c of ctx.settings.channels) {
      const el = $(`seq-t${i}-${c.ch}`);
      if (!el) continue;
      const [lo, hi] = targetLimits(c);
      if (c.mode === "Output") {
        el.onchange = () => { f.targets[c.ch] = el.value === "high" ? hi : lo; store(); };
      } else {
        // µs: 0 is off; anything else is kept inside min and max, in 0.25 µs steps.
        wireNumberBox(el, { fit: (v) => { v = clamp(v, 0, hi / 4); return v === 0 ? 0 : clamp(Math.round(v * 4), lo, hi) / 4; },
          what: `frame ${i + 1} channel ${c.ch}`, onSet: (v) => { f.targets[c.ch] = Math.round(v * 4); store(); } });
      }
    }
    $(`seq-go${i}`).onclick = () => sendFrame(f.targets).then(
      () => report(`Sent "${f.name}".`), failed(`sending "${f.name}"`));
    $(`seq-cur${i}`).onclick = () => {
      if (!vars) return;
      f.targets = currentTargets();
      changed();
      report(`"${f.name}" now holds the current targets.`);
    };
    $(`seq-up${i}`).onclick = () => { [seq.frames[i - 1], seq.frames[i]] = [seq.frames[i], seq.frames[i - 1]]; changed(); };
    $(`seq-down${i}`).onclick = () => { [seq.frames[i + 1], seq.frames[i]] = [seq.frames[i], seq.frames[i + 1]]; changed(); };
    $(`seq-del${i}`).onclick = () => { seq.frames.splice(i, 1); changed(); };
  });

  // Nothing can be edited while a sequence plays, except stopping it.
  if (player.playing)
    $("seq-root").querySelectorAll("button, input, select").forEach(el => { if (el.id !== "seq-stop") el.disabled = true; });
  else $("seq-stop").disabled = true;
}

// ---- Frames on the clipboard ----

// Copy puts every frame of the sequence on the clipboard as Control Center does: one line per
// frame, its name, duration and targets in quarter-µs, separated by tabs. Paste reads that
// text back. Where the page isn't allowed to use the clipboard, each shows a box instead: the
// text selected, to copy, or an empty box to paste into.
function wireCopyAndPaste(seq) {
  $("seq-copy-frames").onclick = async () => {
    const text = framesToText(seq.frames);
    const copied = `${seq.frames.length} frame(s) of "${seq.name}" as tab-separated text: one line per frame, ` +
      "its name, duration (ms) and each channel's target in quarter-µs (6000 = 1500 µs).";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return showCopyBox(text, copied);
    }
    $("seq-paste").innerHTML = "";
    report(`Copied ${copied}`, { ok: true });
  };
  $("seq-paste-frames").onclick = async () => {
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return showPasteBox(seq);
    }
    pasteFrames(seq, text);
  };
}

// The copied text, selected in a box, for when the page can't write the clipboard itself.
function showCopyBox(text, what) {
  $("seq-paste").innerHTML = '<div class="import-preview"><p>This page isn\'t allowed to use the clipboard. ' +
    "The frames are selected in this box: copy them with Ctrl+C or ⌘C.</p>" +
    `<textarea id="seq-copy-box" rows="4" readonly aria-label="Frames to copy">${esc(text)}</textarea>` +
    '<p><button id="seq-paste-cancel">Done</button></p></div>';
  const box = $("seq-copy-box");
  box.focus();
  box.select();
  box.oncopy = () => report(`Copied ${what}`, { ok: true });
  $("seq-paste-cancel").onclick = () => { $("seq-paste").innerHTML = ""; };
}

// A box to paste frames into, for when the page can't read the clipboard itself.
function showPasteBox(seq) {
  $("seq-paste").innerHTML = '<div class="import-preview"><p>This page isn\'t allowed to read the clipboard. ' +
    "Paste the frames into this box (Ctrl+V or ⌘V):</p>" +
    '<textarea id="seq-paste-box" rows="3" aria-label="Paste frames here"></textarea>' +
    '<p><button id="seq-paste-cancel">Cancel</button></p></div>';
  const box = $("seq-paste-box");
  box.focus();
  box.onpaste = (e) => { e.preventDefault(); pasteFrames(seq, e.clipboardData.getData("text/plain")); };
  $("seq-paste-cancel").onclick = () => { $("seq-paste").innerHTML = ""; };
}

// Frames from tab-separated text, fitted to this Maestro's channels and each servo's limits.
// With frames already in the sequence, the person chooses to replace them or add these after.
function pasteFrames(seq, text) {
  const notes = [];
  const frames = framesFromText(text, notes);
  if (!frames.length) {
    $("seq-paste").innerHTML = "";
    return report("The clipboard holds no frames. Frames are lines of a name, a duration and targets, " +
      "separated by tabs, as Copy frames and Control Center copy them.", { error: true });
  }
  const pasted = [{ name: seq.name, frames }];
  fitToChannels(pasted, ctx.settings.channels.length, notes);
  fitToLimits(pasted, notes);
  const finish = (how) => {
    if (how === "replace") seq.frames = frames;
    else for (const f of frames) seq.frames.push({ ...f, name: uniqueName(f.name, seq.frames.map(x => x.name)) });
    store();
    draw();
    for (const n of notes) log(`Pasted frames: ${n}`);
    report((how === "replace" ? `Replaced the frames of "${seq.name}" with ${frames.length} pasted frame(s).`
      : `Added ${frames.length} pasted frame(s) to "${seq.name}".`) + (notes.length ? " See the log for notes." : ""), { ok: true });
  };
  if (!seq.frames.length) return finish("add");
  $("seq-paste").innerHTML = '<div class="import-preview">' +
    `<p>The clipboard has ${frames.length} frame(s): ${frames.map(f => `"${esc(f.name)}"`).join(", ")}.</p>` +
    (notes.length ? "<ul>" + notes.map(n => `<li>${esc(n)}</li>`).join("") + "</ul>" : "") +
    `<p><button id="seq-paste-replace">Replace the ${seq.frames.length} frame(s) here</button> ` +
    '<button id="seq-paste-add">Add them at the end</button> <button id="seq-paste-cancel">Cancel</button></p></div>';
  $("seq-paste-replace").onclick = () => finish("replace");
  $("seq-paste-add").onclick = () => finish("add");
  $("seq-paste-cancel").onclick = () => { $("seq-paste").innerHTML = ""; report("Pasting cancelled."); };
}

// ---- To the Script tab ----

function wireCopyToScript() {
  const toScript = () => $("tab-script")?.click();
  $("seq-to-script").onclick = () => {
    const seq = current();
    let text;
    try { text = loopedScript(seq, ctx.settings.channels); } catch (e) { return report(`Can't copy: ${e.message}.`, { error: true }); }
    if (!putScript(text)) return report("Not copied: the Script tab's script was kept.");
    toScript();
    report(`Copied "${seq.name}" to the Script tab as a script that plays it over and over. Upload it there, and tick ` +
      "\"Run the script when the Maestro starts up\" to play it without a computer.", { ok: true });
  };
  $("seq-all-to-script").onclick = () => {
    const { text, names } = sequenceSubroutines(sequences, ctx.settings.channels, editorScript());
    putScript(text, { append: true });
    toScript();
    report(`Added ${names.length} subroutine(s) to the end of the Script tab's script, each playing one sequence once: ` +
      `${names.join(", ")}. Call them from the script's own code, or start one with Start from.`, { ok: true });
  };
}

// ---- Files ----

function wireLoadAndSave() {
  $("seq-save-file").onclick = () => {
    download(serializeSequencesFile(sequences, { channels: ctx.settings.channels.length }),
      `maestro_${serial()}_sequences.xml`);
    report(`Saved ${sequences.length} sequence(s) to a file.`, { ok: true });
  };

  $("seq-load-file").onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = "";   // so choosing the same file again still fires
    if (!file) return;
    let parsed;
    try {
      parsed = parseSequencesFile(await file.text());
    } catch (e) {
      return report(`${file.name}: ${e.message ?? e}`, { error: true });
    }
    const notes = [...parsed.warnings];
    if (parsed.fromSettingsFile) notes.unshift("This is a Control Center settings file; only its sequences are used.");
    const loaded = fitToChannels(parsed.sequences, ctx.settings.channels.length, notes);
    fitToLimits(loaded, notes);
    if (!loaded.length) return report(`${file.name} has no sequences.`, { error: true });
    pendingLoad = { file: file.name, sequences: loaded, notes };
    if (!sequences.length) return finishLoad("replace");
    showLoadChoice();
  };
}

// The file's sequences replace this Maestro's or are added after them; the person chooses.
function showLoadChoice() {
  const { file, sequences: loaded, notes } = pendingLoad;
  $("seq-load-choice").innerHTML = '<div class="import-preview">' +
    `<p><b>${esc(file)}</b> has ${loaded.length} sequence(s): ${loaded.map(s => `"${esc(s.name)}"`).join(", ")}.</p>` +
    (notes.length ? "<ul>" + notes.map(n => `<li>${esc(n)}</li>`).join("") + "</ul>" : "") +
    `<p><button id="seq-load-replace">Replace the ${sequences.length} sequence(s) here</button> ` +
    '<button id="seq-load-add">Add them</button> <button id="seq-load-cancel">Cancel</button></p></div>';
  $("seq-load-replace").onclick = () => finishLoad("replace");
  $("seq-load-add").onclick = () => finishLoad("add");
  $("seq-load-cancel").onclick = () => { pendingLoad = null; $("seq-load-choice").innerHTML = ""; report("Loading cancelled."); };
}

function finishLoad(how) {
  const { file, sequences: loaded, notes } = pendingLoad;
  pendingLoad = null;
  if (how === "replace") {
    sequences = loaded;
    selected = 0;
  } else {
    selected = sequences.length;
    for (const s of loaded) sequences.push({ ...s, name: uniqueName(s.name, sequences.map(x => x.name)) });
  }
  store();
  draw();
  for (const n of notes) log(`${file}: ${n}`);
  report(`${how === "replace" ? "Loaded" : "Added"} ${loaded.length} sequence(s) from ${file}.` +
    (notes.length ? " See the log for notes." : ""), { ok: true });
}
