// Sequences as Pololu's Maestro Control Center keeps them, and the files the Sequences tab
// loads and saves. No USB or page code here.
//
// The data follows Pololu's USB SDK (Maestro/Sequencer/Sequence.cs and Frame.cs, MIT license):
// a sequence is {name, frames}; a frame is {name, duration, targets}, where duration is in ms
// (0–65535) and targets has one target per channel in quarter-µs, 0 meaning off. Control
// Center keeps sequences on the computer, not on the Maestro.
//
// In a Control Center settings file, sequences are a <Sequences> element:
//   <Sequences>
//     <Sequence name="Wave">
//       <Frame name="Frame 1" duration="500">6000 4000 0 0 0 0</Frame>
//     </Sequence>
//   </Sequences>
// A sequences file from this app is that same element inside <MaestroSequences version="1">.
// It has a different root on purpose: Control Center can't open it as a settings file, which
// would replace the Maestro's settings. Loading also accepts a whole settings file and takes
// only its sequences.

import { targetLimits, clamp, isServoMode } from "./maestro-settings.js";

export const MAX_DURATION = 0xffff;
export const DEFAULT_DURATION = 500;

// Text made safe inside an XML attribute or element. Shared with settings-file.js.
export const escapeXml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

// An XML file's document; throws if it isn't valid XML. Shared with settings-file.js.
export function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("this file isn't valid XML");
  return doc;
}

// ---- Reading ----

// The sequences in a <Sequences> element. Missing names and durations get the defaults
// Control Center uses, with a warning; a target that isn't a 16-bit number is read as 0,
// as the SDK does (Frame.setTargetsFromString).
export function readSequences(sequencesEl, warnings = []) {
  const children = (el, tag) => [...el.children].filter(e => e.tagName === tag);
  return children(sequencesEl, "Sequence").map((seqEl, s) => {
    const name = seqEl.getAttribute("name") ?? `Sequence ${s + 1}`;
    if (!seqEl.hasAttribute("name")) warnings.push(`Sequence ${s + 1} has no name.`);
    const frames = children(seqEl, "Frame").map((f, i) => {
      const frameName = f.getAttribute("name") ?? `Frame ${i + 1}`;
      const durationText = f.getAttribute("duration");
      let duration = durationText === null ? NaN : Number(durationText.trim());
      if (!Number.isInteger(duration) || duration < 0 || duration > MAX_DURATION) {
        warnings.push(`"${name}", ${frameName}: invalid duration "${durationText ?? ""}"; using ${DEFAULT_DURATION} ms.`);
        duration = DEFAULT_DURATION;
      }
      let bad = false;
      const targets = f.textContent.trim().split(/\s+/).filter(Boolean).map(t => {
        const v = /^\d+$/.test(t) ? +t : NaN;
        if (v >= 0 && v <= 0xffff) return v;
        bad = true;
        return 0;
      });
      if (bad) warnings.push(`"${name}", ${frameName}: a target wasn't a number from 0 to 65535 and was read as 0.`);
      return { name: frameName, duration, targets };
    });
    return { name, frames };
  });
}

// Parse a sequences file, or a Control Center settings file for just its sequences.
// Returns {sequences, warnings, fromSettingsFile}; throws if the file has neither.
export function parseSequencesFile(text) {
  const doc = parseXml(text);
  const root = doc.documentElement;
  if (root.tagName !== "MaestroSequences" && root.tagName !== "UscSettings")
    throw new Error("this isn't a Maestro sequences file or Control Center settings file");
  const warnings = [];
  const fromSettingsFile = root.tagName === "UscSettings";
  if (!fromSettingsFile && root.getAttribute("version") !== "1")
    warnings.push(`Unrecognized sequences file version "${root.getAttribute("version") ?? ""}".`);
  const sequencesEl = [...root.children].find(e => e.tagName === "Sequences");
  if (!sequencesEl) {
    if (fromSettingsFile) return { sequences: [], warnings, fromSettingsFile };
    throw new Error("the file has no <Sequences> element");
  }
  return { sequences: readSequences(sequencesEl, warnings), warnings, fromSettingsFile };
}

// ---- Writing ----

// The <Sequences> element as lines, indented as Control Center writes it inside a settings file.
export function sequencesXml(sequences, indent = "  ") {
  if (!sequences.length) return [`${indent}<Sequences />`];
  const lines = [`${indent}<Sequences>`];
  for (const seq of sequences) {
    lines.push(`${indent}  <Sequence name="${escapeXml(seq.name)}">`);
    for (const f of seq.frames)
      lines.push(`${indent}    <Frame name="${escapeXml(f.name)}" duration="${f.duration}">${f.targets.join(" ")}</Frame>`);
    lines.push(`${indent}  </Sequence>`);
  }
  lines.push(`${indent}</Sequences>`);
  return lines;
}

// A sequences file, with Windows line endings like Control Center's files.
export function serializeSequencesFile(sequences, { channels } = {}) {
  return [
    "<!--Pololu Maestro sequences, saved by Maestro WebUSB Control Center. Each frame lists one target",
    "    per channel in quarter-microseconds (6000 = 1500 us); 0 is off. Control Center settings files",
    "    hold sequences in this same <Sequences> element.-->",
    `<MaestroSequences version="1"${channels ? ` channels="${channels}"` : ""}>`,
    ...sequencesXml(sequences),
    "</MaestroSequences>",
  ].join("\r\n") + "\r\n";
}

// ---- Frames as text ----
// Control Center copies frames to the clipboard as tab-separated text, one frame per line: its
// name, its duration in ms, then one target per channel in quarter-µs, with no heading (SDK
// Frame.copyToClipboard and getFromClipboard). A spreadsheet pastes that as rows and copies the
// rows back the same way, so frames can be edited there.

export const MAX_FRAME_NAME = 80;   // pasted names are cut to this, as Control Center does

// Frames as Control Center's tab-separated text, with Windows line endings like its files.
// A tab or line break in a name would start a new column or frame, so it becomes a space.
export function framesToText(frames) {
  return frames.map(f => [f.name.replace(/[\t\r\n]+/g, " "), f.duration, ...f.targets].join("\t") + "\r\n").join("");
}

// The frames in tab-separated text, read as Control Center reads them: a line with fewer than
// three columns (name, duration, a target) is skipped; a duration that isn't a whole number from
// 0 to 65535 becomes 500 ms, and such a target 0, each with a warning. Empty cells at the end of
// a line, which a spreadsheet adds when more columns were selected, are dropped, and a name a
// spreadsheet put in quotes is unquoted. Fitting the targets to a Maestro's channels is left to
// fitToChannels.
export function framesFromText(text, warnings = []) {
  const frames = [];
  const whole = (t) => (/^\d+$/.test(t.trim()) && +t <= 0xffff ? +t : NaN);
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, ""), parts = line.split("\t");
    while (parts.length > 2 && !parts.at(-1).trim()) parts.pop();
    if (parts.length < 3) {
      if (line.trim()) warnings.push(`Line ${i + 1} doesn't have a name, a duration and targets, separated by tabs, so it was skipped.`);
      return;
    }
    let name = parts[0].trim();
    if (/^"[^]*"$/.test(name)) name = name.slice(1, -1).replace(/""/g, '"');
    if (!name) name = `Frame ${frames.length + 1}`;
    if (name.length > MAX_FRAME_NAME) {
      warnings.push(`Line ${i + 1}: the name is cut to ${MAX_FRAME_NAME} characters.`);
      name = name.slice(0, MAX_FRAME_NAME);
    }
    let duration = whole(parts[1]);
    if (Number.isNaN(duration)) {
      warnings.push(`"${name}": duration "${parts[1]}" isn't a whole number from 0 to 65535; using ${DEFAULT_DURATION} ms.`);
      duration = DEFAULT_DURATION;
    }
    const targets = parts.slice(2).map(whole);
    if (targets.some(Number.isNaN))
      warnings.push(`"${name}": a target wasn't a whole number from 0 to 65535 (quarter-µs) and was read as 0.`);
    frames.push({ name, duration, targets: targets.map(t => (Number.isNaN(t) ? 0 : t)) });
  });
  return frames;
}

// ---- Helpers ----

// Give every frame exactly one target per channel, as Control Center does: missing targets
// are 0 (off) and extra ones are dropped. Adds a note for each sequence that changed.
export function fitToChannels(sequences, channels, notes = []) {
  for (const seq of sequences) {
    const lengths = [...new Set(seq.frames.map(f => f.targets.length))];
    if (lengths.some(n => n !== channels)) {
      const fixes = [];
      if (lengths.some(n => n > channels)) fixes.push("extra targets are dropped");
      if (lengths.some(n => n < channels)) fixes.push("missing targets are off (0)");
      notes.push(`"${seq.name}" has frames with ${lengths.join(" or ")} targets; this Maestro has ` +
        `${channels} channels, so ${fixes.join(" and ")}.`);
    }
    for (const f of seq.frames)
      f.targets = Array.from({ length: channels }, (_, ch) => f.targets[ch] ?? 0);
  }
  return sequences;
}

// A servo target kept inside the channel's stored min and max: below min becomes min, above
// max becomes max. 0 is left alone: it means off. Other modes are left alone.
export function limitServo(c, target) {
  if (!isServoMode(c.mode) || target === 0) return target;
  const [lo, hi] = targetLimits(c);
  return clamp(target, lo, hi);
}

// Apply limitServo to every frame of these sequences, for the Maestro's channels (stored
// settings), adding a note for each value changed. Frames can be outside the limits when they
// come from a file, or were saved before a servo's min or max was changed.
export function fitToLimits(sequences, channels, notes = []) {
  for (const s of sequences) for (const f of s.frames) for (const c of channels) {
    const t = f.targets[c.ch], v = limitServo(c, t);
    if (v === t) continue;
    notes.push(`"${s.name}", ${f.name}, channel ${c.ch}: ${t / 4} µs is ${v > t ? "below the min" : "above the max"}, ` +
      `so it is now ${v / 4} µs.`);
    f.targets[c.ch] = v;
  }
  return notes;
}

// name, or name (2), (3)… if another sequence already has it.
export function uniqueName(name, taken) {
  const names = new Set(taken);
  if (!names.has(name)) return name;
  for (let n = 2; ; n++) if (!names.has(`${name} (${n})`)) return `${name} (${n})`;
}
