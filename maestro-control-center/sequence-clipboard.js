// The Sequences tab's Copy frames and Paste frames: a sequence's frames on the clipboard as
// Control Center puts them there, one line per frame, its name, duration and targets in
// quarter-µs, separated by tabs (sequence-file.js reads and writes that text). Where the page
// isn't allowed to use the clipboard, each shows a box instead: the text selected, to copy, or
// an empty box to paste into. The boxes and the replace-or-add question go in #seq-paste.

import { $, esc, log, report, askChoice } from "./ui.js";
import { fitToChannels, fitToLimits, uniqueName, framesToText, framesFromText } from "./sequence-file.js";

// Wire the two buttons for seq. channels: the Maestro's stored channel settings, which pasted
// frames are fitted to. onChange: called after pasting changes seq's frames.
export function wireFrameClipboard(seq, channels, onChange) {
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
      return showPasteBox((pasted) => pasteFrames(seq, channels, pasted, onChange));
    }
    pasteFrames(seq, channels, text, onChange);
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
function showPasteBox(onPaste) {
  $("seq-paste").innerHTML = '<div class="import-preview"><p>This page isn\'t allowed to read the clipboard. ' +
    "Paste the frames into this box (Ctrl+V or ⌘V):</p>" +
    '<textarea id="seq-paste-box" rows="3" aria-label="Paste frames here"></textarea>' +
    '<p><button id="seq-paste-cancel">Cancel</button></p></div>';
  const box = $("seq-paste-box");
  box.focus();
  box.onpaste = (e) => { e.preventDefault(); onPaste(e.clipboardData.getData("text/plain")); };
  $("seq-paste-cancel").onclick = () => { $("seq-paste").innerHTML = ""; };
}

// Frames from tab-separated text, fitted to this Maestro's channels and each servo's limits.
// With frames already in the sequence, the person chooses to replace them or add these after.
function pasteFrames(seq, channels, text, onChange) {
  const notes = [];
  const frames = framesFromText(text, notes);
  if (!frames.length) {
    $("seq-paste").innerHTML = "";
    return report("The clipboard holds no frames. Frames are lines of a name, a duration and targets, " +
      "separated by tabs, as Copy frames and Control Center copy them.", { error: true });
  }
  const pasted = [{ name: seq.name, frames }];
  fitToChannels(pasted, channels.length, notes);
  fitToLimits(pasted, channels, notes);
  const finish = (how) => {
    if (how === "replace") seq.frames = frames;
    else for (const f of frames) seq.frames.push({ ...f, name: uniqueName(f.name, seq.frames.map(x => x.name)) });
    onChange();
    for (const n of notes) log(`Pasted frames: ${n}`);
    report((how === "replace" ? `Replaced the frames of "${seq.name}" with ${frames.length} pasted frame(s).`
      : `Added ${frames.length} pasted frame(s) to "${seq.name}".`) + (notes.length ? " See the log for notes." : ""), { ok: true });
  };
  if (!seq.frames.length) return finish("add");
  askChoice($("seq-paste"),
    `<p>The clipboard has ${frames.length} frame(s): ${frames.map(f => `"${esc(f.name)}"`).join(", ")}.</p>`, notes,
    [[`Replace the ${seq.frames.length} frame(s) here`, () => finish("replace")], ["Add them at the end", () => finish("add")]],
    () => report("Pasting cancelled."));
}
