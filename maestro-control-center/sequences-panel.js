// The Sequences tab: Control Center-style sequences, edited here and played from this page.
// A frame holds one target per channel and a duration; playing sends each frame's targets,
// then waits its duration, so playback stops with this page. To run on the Maestro by itself, a
// sequence is copied to the Script tab as a script (sequence-script.js), looped or as
// subroutines, as Control Center's Copy Sequence to Script buttons do.
//
// Sequences are kept in this browser per Maestro serial number (extras.js), the same place an
// imported settings file's sequences go, so settings file exports include them.

import { targetLimits, clamp, isOutputHigh, isServoMode } from "./maestro-settings.js";
import { $, esc, table, log, report, download, help, failed, detectBaudWarning, wireNumberBox, filePick, askChoice } from "./ui.js";
import { ICONS, iconButton, labeledButton } from "./icons.js";
import { loadExtras, saveExtras } from "./extras.js";
import { SequencePlayer } from "./sequence-player.js";
import { loopedScript, sequenceSubroutines, sentTarget } from "./sequence-script.js";
import { wireFrameClipboard } from "./sequence-clipboard.js";
import {
  parseSequencesFile, serializeSequencesFile, fitToChannels, fitToLimits, limitServo, uniqueName,
  MAX_DURATION, DEFAULT_DURATION,
} from "./sequence-file.js";

let ctx = null;          // the page's ctx (app.js)
let vars = null;         // the latest status read, for "Add current as frame"
let sequences = [];      // this Maestro's sequences
let selected = 0;        // index of the sequence shown
let playingFrame = -1;   // index of the frame being played, or -1
let loop = false;        // the Loop box, kept across redraws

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
      '<p class="note">Set the servos and outputs with the sliders and buttons on the <b>Control</b> tab, then ' +
      "click <b>Add current as frame</b>: it adds the Maestro's current targets as a new frame at the end. " +
      "Repeat for each position, and set each frame's <b>Duration</b>: how long to wait after sending it.</p>" +
      '<p class="note">In a frame, a servo\'s value is its position in µs, between the channel\'s stored min ' +
      "and max (shown in the column heading), or 0 for off. A value outside that range is set to the nearest " +
      "limit. An output is low (0) or high (1). Input channels are not sent.</p>" +
      '<p class="note">A frame\'s <b>play</b> button (the triangle) sends that one frame now; <b>Use current</b> replaces a frame\'s targets with the ' +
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
  const notes = fitToLimits(sequences, c.settings.channels);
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
  // Grouped by what the buttons act on: every sequence here, the one chosen, then its frames.
  let html = '<div class="seq-bar" role="group" aria-labelledby="seq-all-label">' +
    '<span class="bar-label" id="seq-all-label">All sequences</span>' +
    labeledButton("seq-new", [ICONS.add], "New sequence") +
    labeledButton("seq-save-file", [ICONS.save], "Save sequences to file", { disabled: !sequences.length }) +
    filePick("seq-load-file", "Load sequences from file", ".xml,.txt,text/xml,text/plain") +
    // To the Script tab, as Control Center's Copy all Sequences to Script.
    labeledButton("seq-all-to-script", [ICONS.copy, ICONS.sequence, ICONS.sequence], "Copy all sequences to script",
      { title: "Add a subroutine for each sequence, playing it once, to the end of the Script tab's script",
        disabled: !sequences.length }) +
    '</div><div id="seq-load-choice"></div>';

  html += '<div class="seq-bar">' + (sequences.length
    ? '<label>Sequence <select id="seq-select">' + sequences.map((s, i) =>
        `<option value="${i}"${i === selected ? " selected" : ""}>${esc(s.name)}</option>`).join("") + "</select></label> " +
      `<label>Name <input type="text" id="seq-name" value="${esc(seq.name)}" aria-label="Sequence name"></label> ` +
      labeledButton("seq-delete", [ICONS.trash], "Delete sequence") +
      // As Control Center's Copy Sequence to Script.
      labeledButton("seq-to-script", [ICONS.copy, ICONS.sequence], "Copy sequence to script",
        { title: "Replace the Script tab's script with one that plays this sequence over and over",
          disabled: !seq.frames.length })
    : "<span>No sequences yet: click <b>New sequence</b> or load a file.</span>") + "</div>";

  if (seq) {
    html += '<div class="seq-bar seq-player">' + labeledButton("seq-play", [ICONS.run], "Play") +
      `<label><input type="checkbox" id="seq-loop"${loop ? " checked" : ""}> Loop</label> ` +
      labeledButton("seq-stop", [ICONS.stop], "Stop") + ' <span id="seq-now" aria-live="polite"></span></div>';
    html += seq.frames.length
      ? table(["#", "Frame", "Duration<br>(ms)", ...channels.map(c => channelHeader(c, names)), ""], seq.frames.map((f, i) => [
          i + 1,
          `<input type="text" id="seq-fname${i}" value="${esc(f.name)}" aria-label="Frame ${i + 1} name">`,
          `<input type="number" id="seq-dur${i}" min="0" max="${MAX_DURATION}" step="1" value="${f.duration}" aria-label="Frame ${i + 1} duration (ms)">`,
          ...channels.map(c => targetCell(c, f, i)),
          iconButton(`seq-go${i}`, `Send frame ${i + 1}'s targets now`, ICONS.run, { cls: "small icon", size: 14 }) + " " +
          `<button class="small" id="seq-cur${i}" title="Replace this frame's targets with the Maestro's current targets">Use current</button> ` +
          `<button class="small" id="seq-up${i}" aria-label="Move frame ${i + 1} up"${i ? "" : " disabled"}>↑</button> ` +
          `<button class="small" id="seq-down${i}" aria-label="Move frame ${i + 1} down"${i < seq.frames.length - 1 ? "" : " disabled"}>↓</button> ` +
          iconButton(`seq-del${i}`, `Delete frame ${i + 1}`, ICONS.trash, { cls: "small icon", size: 14 }),
        ]), { id: "seq-frames" })
      : "<p>This sequence has no frames.</p>";
    html += '<div class="button-row">' +
      labeledButton("seq-add", [ICONS.add, ICONS.frame], "Add current as frame",
        { title: "Add the Maestro's current targets as a new frame at the end" }) +
      labeledButton("seq-copy-frames", [ICONS.copy, ICONS.frames], "Copy frames",
        { title: "Copy this sequence's frames as tab-separated text, as Control Center does, to paste into a " +
          "spreadsheet or another sequence", disabled: !seq.frames.length }) +
      labeledButton("seq-paste-frames", [ICONS.paste, ICONS.frames], "Paste frames",
        { title: "Paste frames copied here, from Control Center or from a spreadsheet" }) +
      '</div><div id="seq-paste"></div>';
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
    const label = del.querySelector(".label");
    label.textContent = `Delete "${seq.name}"? Click again`;
    setTimeout(() => { if (del.isConnected) { delete del.dataset.confirm; label.textContent = "Delete sequence"; } }, 4000);
  };

  $("seq-add").onclick = () => {
    if (!vars) return report("No status read yet; try again in a moment.", { error: true });
    seq.frames.push({ name: uniqueName(`Frame ${seq.frames.length + 1}`, seq.frames.map(f => f.name)),
      duration: DEFAULT_DURATION, targets: currentTargets() });
    changed();
  };

  wireFrameClipboard(seq, ctx.settings.channels, changed);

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

// ---- To the Script tab ----

function wireCopyToScript() {
  const toScript = () => $("tab-script")?.click();
  const one = $("seq-to-script");   // drawn only while there's a sequence
  if (one) one.onclick = () => {
    const seq = current();
    let text;
    try { text = loopedScript(seq, ctx.settings.channels); } catch (e) { return report(`Can't copy: ${e.message}.`, { error: true }); }
    if (!ctx.putScript(text)) return report("Not copied: the Script tab's script was kept.");
    toScript();
    report(`Copied "${seq.name}" to the Script tab as a script that plays it over and over. Upload it there, and tick ` +
      "\"Run the script when the Maestro starts up\" to play it without a computer.", { ok: true });
  };
  $("seq-all-to-script").onclick = () => {
    const { text, names } = sequenceSubroutines(sequences, ctx.settings.channels, ctx.editorScript());
    ctx.putScript(text, { append: true });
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
    fitToLimits(loaded, ctx.settings.channels, notes);
    if (!loaded.length) return report(`${file.name} has no sequences.`, { error: true });
    const load = { file: file.name, sequences: loaded, notes };
    if (!sequences.length) return finishLoad("replace", load);
    // The file's sequences replace this Maestro's or are added after them; the person chooses.
    askChoice($("seq-load-choice"),
      `<p><b>${esc(file.name)}</b> has ${loaded.length} sequence(s): ${loaded.map(s => `"${esc(s.name)}"`).join(", ")}.</p>`,
      notes, [[`Replace the ${sequences.length} sequence(s) here`, () => finishLoad("replace", load)],
        ["Add them", () => finishLoad("add", load)]],
      () => report("Loading cancelled."));
  };
}

function finishLoad(how, { file, sequences: loaded, notes }) {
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
