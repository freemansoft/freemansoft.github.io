// The Maestro's state in one line in the status bar under the title, so it's seen from every
// tab: whether the script is running, its errors, and on a Mini its performance flags.
// app.js shows it after each status read and clears it on disconnecting. Each channel's own
// readings are on the Control tab (controls-panel.js).

import { errorNames } from "./maestro-settings.js";
import { $, esc, log } from "./ui.js";

// The performance flags set in a status read, by name (Mini Maestros; the model names them).
const performanceProblems = (model, flags) => model.performanceFlags.filter((_, bit) => flags & (1 << bit));

export function showDeviceStatus(maestro, vars) {
  const el = $("device-status");
  // A Mini reports each performance flag once, so it is logged as well as shown.
  const problems = vars.performanceFlags === undefined ? null : performanceProblems(maestro.model, vars.performanceFlags);
  if (problems?.length) log(`performance flags: ${problems.join(", ")} (the Maestro couldn't keep up)`);
  const errors = errorNames(vars.errors);
  const parts = [`Script ${vars.scriptDone ? "stopped" : "running"} at ${vars.programCounter}`];
  parts.push(errors.length ? `<span class="bad">Errors: ${esc(errors.join(", "))}</span>` : "No errors");
  if (problems?.length) parts.push(`<span class="bad">Couldn't keep up: ${esc(problems.join(", "))}</span>`);
  el.innerHTML = parts.join(" · ");
  el.title = `Last status read ${new Date().toLocaleTimeString()}: ${vars.bytes} bytes, errors 0x${vars.errors.toString(16)}` +
    (vars.performanceFlags === undefined ? "" : `, performance flags 0x${vars.performanceFlags.toString(16)}`) + ".";
}

export function clearDeviceStatus() {
  const el = $("device-status");
  el.textContent = "";
  el.title = "";
}
