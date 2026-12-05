// Live control: a slider per Servo channel and Low/High buttons per Output channel.
// These send targets only (SET_TARGET); they never change stored settings.

import { targetLimits, clamp, isOutputHigh } from "./maestro.js";
import { $, us, table, log, help } from "./ui.js";

// An Output's level, as low (0) or high (1) rather than off and on: which level is "off"
// depends on what is wired to the pin.
export const outputLevel = (target) => isOutputHigh(target) ? "high (1)" : "low (0)";

let loggedFirstTarget = false;
function sendTarget(maestro, ch, quarterUs) {
  maestro.setTargetSoon(ch, quarterUs).then(() => {
    if (!loggedFirstTarget) { log(`SET_TARGET worked (channel ${ch}, ${us(quarterUs)})`); loggedFirstTarget = true; }
  }, (e) => log(`setting channel ${ch}'s target failed: ${e.message ?? e}`));
}

const channelsIn = (settings, mode) => settings.channels.filter(c => c.mode === mode);

// When each channel's slider or On box was last touched here. Status reads that start before
// a touch can still carry the old target, so a slider follows the Maestro's targets (from a
// playing sequence, say) only once it has been left alone for a moment.
const touched = new Map();
const LEAVE_ALONE_MS = 1000;

export function render({ settings }) {
  const servos = channelsIn(settings, "Servo"), outputs = channelsIn(settings, "Output");
  const last = settings.channels.length - 1;
  let html = "<h3>Servo control</h3>";
  html += !servos.length ? "<p>No channel is in Servo mode.</p>"
    : help("About servo control", `<p class="note">Channels are numbered as on the board, 0 to ${last}. ` +
        "Turning a channel <b>On</b> sends its slider's target; turning it off sends target 0, which stops " +
        "the pulses so the servo goes limp. <b>All off</b> turns every servo off. Each slider stays inside " +
        "the channel's stored min and max, and follows the Maestro's target when a sequence is playing.</p>") +
      '<div class="button-row"><button id="alloff" title="Turn every servo off: target 0 stops the pulses, ' +
        'so the servos go limp">All off</button></div>' +
      table(["Ch", "On", "Target", "", ""], servos.map((c) => {
        const [lo, hi] = targetLimits(c);
        return [c.ch,
          `<input type="checkbox" id="en${c.ch}" aria-label="Channel ${c.ch} on">`,
          `<input type="range" id="sl${c.ch}" min="${lo}" max="${hi}" step="4" value="${clamp(c.neutral, lo, hi)}" ` +
            `aria-label="Channel ${c.ch} target" disabled>`,
          `<span id="val${c.ch}"></span>`,
          `<button id="center${c.ch}" disabled>Neutral</button>`];
      }));
  if (outputs.length)
    html += "<h3>Outputs</h3>" + table(["Ch", "State", "", ""], outputs.map(({ ch }) => [
      ch, `<span id="ostate${ch}"></span>`,
      `<button id="olow${ch}">Low (0)</button>`, `<button id="ohigh${ch}">High (1)</button>`]));
  return html;
}

// Each control starts from the Maestro's current target, so connecting never moves a servo.
export function wire({ maestro, settings, vars }) {
  const servos = channelsIn(settings, "Servo");
  for (const c of servos) {
    const ch = c.ch, [lo, hi] = targetLimits(c);
    const en = $(`en${ch}`), sl = $(`sl${ch}`), val = $(`val${ch}`), nb = $(`center${ch}`);
    const show = () => { val.textContent = en.checked ? us(+sl.value) : `off (${us(+sl.value)})`; };
    sl.dataset.lo = lo; sl.dataset.hi = hi;
    const { target } = vars.channels[ch];
    if (target) { en.checked = true; sl.value = clamp(target, lo, hi); }
    sl.disabled = nb.disabled = !en.checked;
    show();
    en.onchange = () => {
      touched.set(ch, performance.now());
      sl.disabled = nb.disabled = !en.checked;
      sendTarget(maestro, ch, en.checked ? +sl.value : 0);
      show();
    };
    sl.oninput = () => { touched.set(ch, performance.now()); sendTarget(maestro, ch, +sl.value); show(); };
    nb.onclick = () => { sl.value = clamp(c.neutral, lo, hi); sl.oninput(); };
  }
  if (servos.length) $("alloff").onclick = () => {
    for (const { ch } of servos) {
      const en = $(`en${ch}`);
      if (en.checked) { en.checked = false; en.onchange(); }
    }
  };

  // Low sends the channel's min (below 1500 µs), High its max.
  for (const c of channelsIn(settings, "Output")) {
    const [lo, hi] = targetLimits(c);
    $(`olow${c.ch}`).onclick = () => sendTarget(maestro, c.ch, lo);
    $(`ohigh${c.ch}`).onclick = () => sendTarget(maestro, c.ch, hi);
  }
  update({ settings, vars });
}

// Show each Output's level from the latest status read, and move each servo's slider and On
// box to its current target unless it is being used.
export function update({ settings, vars }) {
  for (const c of channelsIn(settings, "Output")) $(`ostate${c.ch}`).textContent = outputLevel(vars.channels[c.ch].target);
  for (const { ch } of channelsIn(settings, "Servo")) {
    const en = $(`en${ch}`), sl = $(`sl${ch}`);
    if (!en || performance.now() - (touched.get(ch) ?? -Infinity) < LEAVE_ALONE_MS) continue;
    const { target } = vars.channels[ch];
    const on = target !== 0;
    if (on === en.checked && (!on || +sl.value === clamp(target, +sl.dataset.lo, +sl.dataset.hi))) continue;
    en.checked = on;
    if (on) sl.value = clamp(target, +sl.dataset.lo, +sl.dataset.hi);
    sl.disabled = $(`center${ch}`).disabled = !on;
    $(`val${ch}`).textContent = on ? us(+sl.value) : `off (${us(+sl.value)})`;
  }
}
