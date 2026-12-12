// Sequences as Maestro script, so they can run on the Maestro without this page: what Pololu's
// Control Center does with its Sequence tab's two buttons (user's guide, 4.c). No page code.
//
//   loopedScript(sequence, channels)
//     -> a whole script that plays the sequence over and over ("Copy Sequence to Script").
//   sequenceSubroutines(sequences, channels, script)
//     -> { text, names }: text to add to the end of script, with one subroutine per sequence that
//        plays it once ("Copy all Sequences to Script"), for the script's own code to call, or to
//        start from the Script tab or over USB or serial; names: the subroutines' names, in order.
//   sentTarget(channel, target) -> what playing sends a channel: null for an Input (not sent),
//     0 for off, anything else held to the channel's min and max. Playing from the page uses it
//     too, so a script does what Play does.
//
// channels is settings.channels (each channel's mode, min and max).
//
// Each frame is one line: its duration, the targets that changed since the frame before (every
// target, for a sequence's first frame), and a call to a helper that sets those channels and
// waits the duration:
//
//     500 6000 7000 set_ch_0..1   # Frame 2
//
// so a frame costs a few bytes. A helper sets each channel in a range, from the last down to the
// first (the last target is on top of the stack), then delays; channels between the changed ones
// are sent again, unchanged. A frame where nothing changed is just its delay. Helpers are shared
// by every frame and sequence that sets the same channels, so a helper is named after its
// channels (set_ch_0..1 sets channels 0 and 1), not after a frame. This follows the layout of a
// script that appears to come from Control Center; Pololu's guide doesn't show one. That script
// names its helpers frame_0..1, which reads like a frame number, so these are named set_ch_.
//
// Speed and acceleration aren't in frames: the channels' stored settings apply. A duration over
// 32767 ms, the largest number a script can write, is split into several delays.

import { targetLimits, clamp } from "./maestro-settings.js";
import { subroutineNameProblem } from "./script-compiler.js";

const MAX_NUMBER = 32767;

export function sentTarget(c, target) {
  if (c.mode === "Input") return null;
  if (target === 0) return 0;
  const [lo, hi] = targetLimits(c);
  return clamp(target, lo, hi);
}

// The delays for a duration, none over MAX_NUMBER.
function delays(ms) {
  const parts = [];
  for (let left = ms; parts.length === 0 || left > 0; left -= MAX_NUMBER) parts.push(Math.min(left, MAX_NUMBER));
  return parts;
}

// The subroutines a script defines: name (upper case) -> its body's words, comments left out.
function definedSubroutines(script) {
  const words = script.split("\n").flatMap((l) => l.split("#")[0].trim().split(/\s+/).filter(Boolean)).map((w) => w.toUpperCase());
  const subs = new Map();
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== "SUB" || i + 1 >= words.length) continue;
    const end = words.indexOf("SUB", i + 2);
    subs.set(words[i + 1], words.slice(i + 2, end < 0 ? words.length : end).join(" "));
  }
  return subs;
}

// A subroutine name made from a sequence's name: spaces and characters a name can't hold become
// "_", and it's made different from the names already taken (upper case) by adding _2, _3…
function subroutineName(name, taken) {
  let base = name.trim().replace(/[\s#:]+/g, "_").replace(/^_+|_+$/g, "") || "sequence";
  if (subroutineNameProblem(base)) base = `seq_${base}`;
  let result = base;
  for (let k = 2; taken.has(result.toUpperCase()); k++) result = `${base}_${k}`;
  taken.add(result.toUpperCase());
  return result;
}

// The helpers frames call, made as they're first needed. A script that already defines a helper
// of the same name with the same body shares it; one with a different body gets a new name.
function helperMaker(existing, taken) {
  const made = new Map(), defs = [];               // channel list -> name; new definitions
  return {
    use(chs) {
      const key = chs.join(",");
      if (made.has(key)) return made.get(key);
      // The channels as runs: [0, 1, 2, 4] is "0..2_4".
      const runs = [];
      for (const ch of chs) {
        const run = runs.at(-1);
        if (run && ch === run[1] + 1) run[1] = ch; else runs.push([ch, ch]);
      }
      const base = `set_ch_${runs.map(([a, b]) => (a === b ? `${a}` : `${a}..${b}`)).join("_")}`;
      const body = [...chs].reverse().map((ch) => `${ch} servo`);
      const words = [...body, "delay", "return"].join(" ").toUpperCase();
      let name = base;
      if (existing.get(base.toUpperCase()) !== words) {
        name = subroutineName(base, taken);
        defs.push([`sub ${name}`, ...body.map((l) => `  ${l}`), "  delay", "  return"].join("\n"));
      }
      made.set(key, name);
      return name;
    },
    definitions: () => defs,
  };
}

// A sequence's frames as script lines, each calling a helper.
function frameLines(frames, channels, helpers) {
  const sendable = channels.filter((c) => c.mode !== "Input");
  let before = null;                                    // ch -> target sent by the frame before
  return frames.flatMap((f) => {
    const now = new Map(sendable.map((c) => [c.ch, sentTarget(c, f.targets[c.ch])]));
    const changed = sendable.filter((c) => !before || before.get(c.ch) !== now.get(c.ch)).map((c) => c.ch);
    before = now;
    const [first, ...more] = delays(f.duration);
    const comment = f.name ? `   # ${f.name}` : "";
    let line = `  ${first} delay`;
    if (changed.length) {
      const lo = Math.min(...changed), hi = Math.max(...changed);
      const chs = sendable.map((c) => c.ch).filter((ch) => ch >= lo && ch <= hi);
      line = `  ${first} ${chs.map((ch) => now.get(ch)).join(" ")} ${helpers.use(chs)}`;
    }
    return [line + comment, ...more.map((ms) => `  ${ms} delay`)];
  });
}

export function loopedScript(sequence, channels) {
  if (!sequence.frames.length) throw new Error(`"${sequence.name}" has no frames`);
  const helpers = helperMaker(new Map(), new Set());
  const lines = frameLines(sequence.frames, channels, helpers);
  return [
    `# "${sequence.name}", played over and over: made by Copy sequence to script on the Sequences tab.`,
    "# To play it without a computer, upload it and tick \"Run the script when the Maestro starts up\".",
    "begin",
    ...lines,
    "repeat",
    "",
    ...helpers.definitions().flatMap((d) => [d, ""]),
  ].join("\n");
}

export function sequenceSubroutines(sequences, channels, script = "") {
  const existing = definedSubroutines(script);
  const taken = new Set(existing.keys());
  const helpers = helperMaker(existing, taken);
  const names = [], blocks = [];
  for (const seq of sequences) {
    const name = subroutineName(seq.name, taken);
    names.push(name);
    blocks.push([`# ${seq.name}`, `sub ${name}`, ...frameLines(seq.frames, channels, helpers), "  return"].join("\n"));
  }
  // An empty script would run straight into the first subroutine and fail at its RETURN.
  const start = script.trim() ? [] : [
    "# Nothing runs by itself: the subroutines below are started from your own code, from the",
    "# Script tab's Start from, or over USB or serial.",
    "quit",
    "",
  ];
  const text = [
    ...start,
    "### Sequence subroutines: ###",
    "# Made by Copy all sequences to script on the Sequences tab. Each plays its sequence once.",
    "",
    ...blocks.flatMap((b) => [b, ""]),
    ...helpers.definitions().flatMap((d) => [d, ""]),
  ].join("\n");
  return { text, names };
}
