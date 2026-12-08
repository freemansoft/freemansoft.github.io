// Live status from the Maestro's status reads: drawn once, then its cells are updated on each poll.

import { inputVolts, isInputHigh } from "./maestro.js";
import { $, us, table, log } from "./ui.js";
import { outputLevel, pwmLabel } from "./controls-panel.js";

// The Position column's widest text, so the column keeps one width as readings change: a
// digital-only input's on a Mini 18 or 24, otherwise an analog input's.
const widestPosition = (maestro) => maestro.model.channels > maestro.model.analogInputs
  ? "input high (1), reads 1023" : "input 1023 (5.00 V)";

export function render({ maestro, settings }) {
  const pos = (ch) => `<span class="steady-width" data-widest="${widestPosition(maestro)}"><span id="live-pos${ch}"></span></span>`;
  return '<h3>Live status</h3><p id="live-info"></p>' +
    table(["Ch", "Position", "Target", "Speed", "Accel"], settings.channels.map(({ ch }) =>
      [ch, pos(ch), ...["tgt", "spd", "acc"].map(k => `<span id="live-${k}${ch}"></span>`)]));
}

export function wire(ctx) { update(ctx); }

// The performance flags set in a status read, by name (Mini Maestros; the model names them).
const performanceProblems = (model, flags) => model.performanceFlags.filter((_, bit) => flags & (1 << bit));

// An Output's cells: its level and target, or while PWM runs on it, "PWM n%".
const output = (target, pwm) => pwm ? [`output ${pwm}`, "", "", ""] : [`output ${outputLevel(target)}`, us(target), "", ""];

export function update({ maestro, settings, vars }) {
  // A Mini reports each performance flag once, so it is logged as well as shown.
  const problems = vars.performanceFlags === undefined ? null : performanceProblems(maestro.model, vars.performanceFlags);
  if (problems?.length) log(`performance flags: ${problems.join(", ")} (the Maestro couldn't keep up)`);
  $("live-info").textContent = `Status read: ${vars.bytes} bytes, errors 0x${vars.errors.toString(16)}, ` +
    (problems ? `performance flags: ${problems.length ? problems.join(", ") : "none"}, ` : "") +
    `script ${vars.scriptDone ? "stopped" : "running"} at ${vars.programCounter}, ` +
    `updated ${new Date().toLocaleTimeString()}`;
  for (const { ch, mode } of settings.channels) {
    const { position, target, speed, accel } = vars.channels[ch];
    // An Input's position is its reading: 0–1023 for 0–5 V, or only high or low on channels
    // with digital-only inputs.
    const input = () => ch < maestro.model.analogInputs
      ? `input ${position} (${inputVolts(position).toFixed(2)} V)`
      : `input ${isInputHigh(position) ? "high (1)" : "low (0)"}, reads ${position}`;
    const cells = mode === "Input" ? [input(), "", "", ""]
      : mode === "Output" ? output(target, pwmLabel(maestro, ch))
      : [us(position), us(target), speed, accel];
    ["pos", "tgt", "spd", "acc"].forEach((k, i) => { $(`live-${k}${ch}`).textContent = cells[i]; });
  }
}
