// The Sequences tab: Control Center-style sequences, edited here and played from this page.
// A frame holds one target per channel and a duration; playing sends each frame's targets,
// then waits its duration. The Maestro can't play a sequence by itself (that needs it turned
// into a script, which this app can't do yet), so playback stops with this page.
//
// Sequences are kept in this browser per Maestro serial number (extras.js), the same place an
// imported settings file's sequences go, so settings file exports include them.

import { targetLimits, clamp, isOutputHigh } from "./maestro.js";
import { $, esc, table, log, report, download, help } from "./ui.js";
import { loadExtras, saveExtras } from "./extras.js";
import { SequencePlayer } from "./sequence-player.js";
import {
  parseSequencesFile, serializeSequencesFile, fitToChannels, uniqueName, MAX_DURATION, DEFAULT_DURATION,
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

// A channel's target as it will be sent: Input channels are skipped (null), 0 stays off, and
// anything else is kept inside the channel's stored min and max, as the sliders are.
function targetToSend(ch, target) {
  const c = ctx.settings.channels[ch];
  if (c.mode === "Input") return null;
  if (target === 0) return 0;
  const [lo, hi] = targetLimits(c);
  return clamp(target, lo, hi);
}

function sendFrame(targets) {
  const sends = [];
  targets.forEach((t, ch) => {
    const q = targetToSend(ch, t);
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
  if (c.mode !== "Servo" || target === 0) return target;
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
    if (reason === "failed") report(`playing "${name}" failed: ${error.message ?? error}`, { error: true });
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

export function render() {
  // Folded like the other help, but opens onto the same yellow note rather than a white panel.
  return '<details class="help callout-help"><summary>About sequences</summary>' +
    '<div class="callout"><b>Sequences play from this computer, not on the Maestro.</b> As in Pololu\'s ' +
    "Control Center, this page sends each frame's targets over USB and times the frames itself. " +
    "Playback stops if you close or reload this page, disconnect, unplug the Maestro or the computer " +
    "sleeps, and the Maestro won't play a sequence when it starts up. Running a sequence on the " +
    "Maestro by itself needs it turned into a script, which this page can't do yet.</div></details>" +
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
    `<br><span class="channel-name">${c.mode === "Servo" ? `Servo<br>${targetLimits(c).map(q => q / 4).join("–")} µs` : c.mode}</span>`;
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
      'at the end">Add current as frame</button></div>';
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
    wireNumber($(`seq-dur${i}`), f.duration, 0, MAX_DURATION, 1, (v) => { f.duration = v; store(); },
      `frame ${i + 1} duration`);
    for (const c of ctx.settings.channels) {
      const el = $(`seq-t${i}-${c.ch}`);
      if (!el) continue;
      const [lo, hi] = targetLimits(c);
      if (c.mode === "Output") {
        el.onchange = () => { f.targets[c.ch] = el.value === "high" ? hi : lo; store(); };
      } else {
        // µs: 0 is off; anything else is kept inside min and max, in 0.25 µs steps.
        wireNumber(el, f.targets[c.ch] / 4, 0, hi / 4, 0.25, (v) => { f.targets[c.ch] = Math.round(v * 4); store(); },
          `frame ${i + 1} channel ${c.ch}`, (v) => v === 0 ? 0 : clamp(Math.round(v * 4), lo, hi) / 4);
      }
    }
    $(`seq-go${i}`).onclick = () => sendFrame(f.targets).then(
      () => report(`Sent "${f.name}".`), (e) => report(`sending "${f.name}" failed: ${e.message ?? e}`, { error: true }));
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

// A number box that accepts only what can be stored: an empty or non-number entry goes back to
// the old value, anything else is clamped and snapped (snap) before set(v) is called.
function wireNumber(el, value, lo, hi, step, set, what, snap = (v) => Math.round(v / step) * step) {
  el.onchange = () => {
    const v = el.value === "" ? NaN : +el.value;
    const n = Number.isFinite(v) ? snap(clamp(v, lo, hi)) : value;
    if (String(n) !== el.value) log(`${what}: ${el.value || "(empty)"} → ${n}`);
    el.value = value = n;
    set(n);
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
