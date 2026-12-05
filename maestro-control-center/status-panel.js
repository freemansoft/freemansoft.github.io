// Live status from GET_VARIABLES: drawn once, then its cells are updated on each poll.

import { inputVolts } from "./maestro.js";
import { $, us, table } from "./ui.js";
import { outputLevel } from "./controls-panel.js";

export function render({ settings }) {
  return '<h3>Live status</h3><p id="live-info"></p>' +
    table(["Ch", "Position", "Target", "Speed", "Accel"], settings.channels.map(({ ch }) =>
      [ch, ...["pos", "tgt", "spd", "acc"].map(k => `<span id="live-${k}${ch}"></span>`)]));
}

export function wire(ctx) { update(ctx); }

export function update({ settings, vars }) {
  $("live-info").textContent = `GET_VARIABLES: ${vars.bytes} bytes, errors 0x${vars.errors.toString(16)}, ` +
    `script ${vars.scriptDone ? "stopped" : "running"} at ${vars.programCounter}, ` +
    `updated ${new Date().toLocaleTimeString()}`;
  for (const { ch, mode } of settings.channels) {
    const { position, target, speed, accel } = vars.channels[ch];
    // An Input's position is its reading, 0–1023 for 0–5 V.
    const cells = mode === "Input" ? [`input ${position} (${inputVolts(position).toFixed(2)} V)`, "", "", ""]
      : mode === "Output" ? [`output ${outputLevel(target)}`, us(target), "", ""]
      : [us(position), us(target), speed, accel];
    ["pos", "tgt", "spd", "acc"].forEach((k, i) => { $(`live-${k}${ch}`).textContent = cells[i]; });
  }
}
