// The Control tab: a slider per Servo (or Servo Multiplied) channel, Low/High buttons per
// Output channel, each Input's reading, and on a Mini Maestro, the PWM output. Each row also
// shows what the latest status read says about that channel.
// These send live commands only (SET_TARGET, and SET_PWM for the PWM output); they never change
// stored settings, which are on the Settings tab.

import {
  targetLimits, clamp, isServoMode, inputVolts, isInputHigh, PWM_PERIODS, PWM_UNITS_PER_US, pwmOnTimeStep,
} from "./maestro-settings.js";
import { $, esc, us, table, log, help, failed, detectBaudWarning, outputLevel } from "./ui.js";
import { loadExtras } from "./extras.js";

let loggedFirstTarget = false;
function sendTarget(maestro, ch, quarterUs) {
  maestro.setTargetSoon(ch, quarterUs).then(() => {
    if (!loggedFirstTarget) { log(`SET_TARGET worked (channel ${ch}, ${us(quarterUs)})`); loggedFirstTarget = true; }
  }, (e) => log(`setting channel ${ch}'s target failed: ${e.message ?? e}`));
}

const channelsIn = (settings, mode) => settings.channels.filter(c => c.mode === mode);
const servoChannels = (settings) => settings.channels.filter(c => isServoMode(c.mode));

// When each channel's slider or On box was last touched here. Status reads that start before
// a touch can still carry the old target, so a slider follows the Maestro's targets (from a
// playing sequence, say) only once it has been left alone for a moment.
const touched = new Map();
const LEAVE_ALONE_MS = 1000;

// A live value in a cell that keeps the width of widest, so columns don't shift as readings change.
const live = (id, widest) => `<span class="steady-width" data-widest="${widest}"><span id="${id}"></span></span>`;

// The widest text an Input's reading can be: a digital-only input's on a Mini 18 or 24,
// otherwise an analog input's.
const widestReading = (maestro) => maestro.model.channels > maestro.model.analogInputs
  ? "high (1), reads 1023" : "1023 (5.00 V)";

// An Input's reading: 0–1023 for 0–5 V, or only high or low on channels with digital-only inputs.
const inputText = (maestro, ch, position) => ch < maestro.model.analogInputs
  ? `${position} (${inputVolts(position).toFixed(2)} V)`
  : `${isInputHigh(position) ? "high (1)" : "low (0)"}, reads ${position}`;

export function render({ maestro, settings }) {
  const servos = servoChannels(settings), outputs = channelsIn(settings, "Output"), inputs = channelsIn(settings, "Input");
  const last = settings.channels.length - 1;
  // The channel's number, and its name if it has one (named on the Settings tab).
  const names = loadExtras(maestro.serialNumber).names ?? [];
  const chCell = (ch) => ch + (names[ch] ? ` <span class="channel-name">${esc(names[ch])}</span>` : "");
  let html = "<h3>Servos</h3>" + (servos.length ? detectBaudWarning(settings) : "");
  html += !servos.length ? "<p>No channel is in Servo mode.</p>"
    : help("About servo control", `<p class="note">Channels are numbered as on the board, 0 to ${last}. ` +
        "Turning a channel <b>On</b> sends its slider's target; turning it off sends target 0, which stops " +
        "the pulses so the servo goes limp. <b>All off</b> turns every servo off. Each slider stays inside " +
        "the channel's stored min and max, and follows the Maestro's target when a sequence is playing.</p>" +
        '<p class="note"><b>Position</b> is the pulse width the Maestro is sending now. It moves toward the ' +
        "target no faster than the channel's <b>Speed</b> and <b>Accel</b> limits (0 is no limit), which are " +
        "stored on the Settings tab; a script can change them until the next reset.</p>") +
      '<div class="button-row"><button id="alloff" title="Turn every servo off: target 0 stops the pulses, ' +
        'so the servos go limp">All off</button></div>' +
      table(["Ch", "On", "Target", "", "", "Position", "Speed", "Accel"], servos.map((c) => {
        const [lo, hi] = targetLimits(c);
        return [chCell(c.ch),
          `<input type="checkbox" id="en${c.ch}" aria-label="Channel ${c.ch} on">`,
          `<input type="range" id="sl${c.ch}" min="${lo}" max="${hi}" step="4" value="${clamp(c.neutral, lo, hi)}" ` +
            `aria-label="Channel ${c.ch} target" disabled>`,
          `<span id="val${c.ch}"></span>`,
          `<button id="center${c.ch}" disabled>Neutral</button>`,
          live(`live-pos${c.ch}`, "0000.00 µs"), live(`live-spd${c.ch}`, "0000"), live(`live-acc${c.ch}`, "000")];
      }));
  if (outputs.length)
    html += "<h3>Outputs</h3>" + table(["Ch", "State", "", ""], outputs.map(({ ch }) => [
      // The PWM channel's state can read "PWM 0%" to "PWM 100.0%": keep it at the widest, so
      // the column doesn't change width as the duty changes.
      chCell(ch), live(`ostate${ch}`, ch === maestro.model.pwmChannel ? "PWM 100.0%" : "high (1)"),
      `<button id="olow${ch}">Low (0)</button>`, `<button id="ohigh${ch}">High (1)</button>`]));
  if (inputs.length)
    html += "<h3>Inputs</h3>" + table(["Ch", "Reading"], inputs.map(({ ch }) =>
      [chCell(ch), live(`live-in${ch}`, widestReading(maestro))]));
  return html + renderPwm(maestro, settings);
}

// ---- PWM output (Mini Maestros) ----

// The Maestro can't report its PWM setting, so the control starts at 50%, 11.8 kHz, off.
// A redraw (after a save, which reinitializes the Maestro and so turns PWM off, or on
// reconnecting) shows it off again but keeps the frequency and duty chosen here.
const pwm = { on: false, period: PWM_PERIODS[1], onTime: PWM_PERIODS[1] / 2, since: -Infinity };
const kHz = (period) => { const k = 1000 * PWM_UNITS_PER_US / period; return k.toFixed(k >= 10 ? 1 : 2); };
const usOf = (units) => +(units / PWM_UNITS_PER_US).toFixed(2);
const pwmPercent = () => (100 * pwm.onTime / pwm.period).toFixed(1).replace(/\.0$/, "");
const pwmState = () => `PWM ${pwmPercent()}%`;
const pwmText = () => `${pwmPercent()}%, high ${usOf(pwm.onTime)} of ${usOf(pwm.period)} µs` + (pwm.on ? "" : " (off)");

// What channel ch's output is doing if it's the PWM output and PWM is on ("PWM 50%"), else null.
const pwmLabel = (maestro, ch) => pwm.on && ch === maestro.model.pwmChannel ? pwmState() : null;

// The PWM channel, if this Maestro has one and it's set to Output (PWM needs Output mode); else null.
function usablePwmChannel(maestro, settings) {
  const ch = maestro.model.pwmChannel;
  return ch !== undefined && settings.channels[ch].mode === "Output" ? ch : null;
}

function renderPwm(maestro, settings) {
  pwm.on = false;
  const ch = maestro.model.pwmChannel;
  if (ch === undefined) return "";
  let html = `<h3>PWM output (channel ${ch})</h3>`;
  if (usablePwmChannel(maestro, settings) === null)
    return html + `<p class="note">Channel ${ch} is the hardware PWM output. Set it to <b>Output</b> on the Settings tab to use it.</p>`;
  return html + help("About the PWM output", `<p class="note">Channel ${ch} can send a steady square wave ` +
      "(SET_PWM 0x8A), for example to dim an LED or drive a motor driver: the duty is the share of each period " +
      `the pin is high. While it's on, channel ${ch}'s Low and High buttons are locked. Frequencies are ` +
      "Pololu's recommended periods, which allow both 0% and 100% (user's guide section 4.a).</p>" +
      `<p class="note"><b>Why an On box here, and not a PWM mode on the Settings tab:</b> the Maestro stores ` +
      `no PWM setting. On the Settings tab, channel ${ch} is just an Output. Turning PWM on is a live command, ` +
      "like moving a servo: it lasts until the Maestro loses power or resets, a setting is saved (saving " +
      `reinitializes the Maestro), or something sets channel ${ch}'s target. A script or sequence doing that ` +
      "turns PWM off, and this then shows it off. The Maestro can't report whether PWM is on, so this always " +
      "starts off.</p>" +
      `<p class="note">To have PWM come on at power-up without the computer, upload a script that uses ` +
      "<code>pwm</code> (on time, then period, in 1/48 µs; <code>2040 4080 pwm</code> is 50% at 11.8 kHz) and " +
      "set it to run at startup on the Script tab.</p>") +
    table(["On", "Frequency", "Duty", ""], [[
      // Always drawn off: the Maestro can't say whether PWM is on, and a save turns it off.
      '<input type="checkbox" id="pwm-on" aria-label="PWM on">',
      '<select id="pwm-period" aria-label="PWM frequency">' + PWM_PERIODS.map(p =>
        `<option value="${p}"${p === pwm.period ? " selected" : ""}>${kHz(p)} kHz</option>`).join("") + "</select>",
      `<input type="range" id="pwm-duty" min="0" max="${pwm.period}" step="${pwmOnTimeStep(pwm.period)}" value="${pwm.onTime}" aria-label="PWM on time">`,
      '<span id="pwm-val"></span>']]);
}

// Show the PWM state: the control's text, and on the PWM channel's Outputs row, "PWM n%" with
// Low and High locked while it's on.
function showPwm(ch) {
  const val = $("pwm-val");
  if (!val) return;
  $("pwm-on").checked = pwm.on;
  val.textContent = pwmText();
  val.title = `On time ${pwm.onTime} and period ${pwm.period}, in units of 1/${PWM_UNITS_PER_US} µs (SET_PWM)`;
  if (pwm.on) $(`ostate${ch}`).textContent = pwmState();
  for (const id of [`olow${ch}`, `ohigh${ch}`]) {
    $(id).disabled = pwm.on;
    $(id).title = pwm.on ? "PWM is on: turn it off below to use Low and High" : "";
  }
}

function wirePwm(maestro, settings) {
  const ch = usablePwmChannel(maestro, settings);
  if (ch === null) return;
  const on = $("pwm-on"), period = $("pwm-period"), duty = $("pwm-duty");
  const send = () => { if (pwm.on) maestro.setPwmSoon(pwm.onTime, pwm.period).catch(failed("PWM")); };
  on.onchange = () => {
    pwm.on = on.checked;
    if (pwm.on) {
      // Target 0 first, so a status read showing any other target means something else has
      // since taken the channel (see update).
      pwm.since = performance.now();
      maestro.setTargetSoon(ch, 0).catch(failed(`setting channel ${ch}'s target`));
      send();
    } else {
      maestro.disablePwm().catch(failed("turning PWM off"));
    }
    log(pwm.on ? `PWM on: ${kHz(pwm.period)} kHz, ${pwmText()}` : `PWM off (channel ${ch} target 0)`);
    showPwm(ch);
  };
  // A new frequency keeps the duty, rounded to the new period's on-time step.
  period.onchange = () => {
    const p = +period.value, step = pwmOnTimeStep(p);
    pwm.onTime = Math.round(pwm.onTime / pwm.period * p / step) * step;
    pwm.period = p;
    Object.assign(duty, { max: p, step });
    duty.value = pwm.onTime;
    send(); showPwm(ch);
  };
  duty.oninput = () => { pwm.onTime = +duty.value; send(); showPwm(ch); };
  showPwm(ch);
}

// PWM on, but the PWM channel's target isn't 0: a script, a sequence or another program set
// it, which turns PWM off. Show it off. Reads that started before PWM was turned on are skipped.
// (PWM is on only while a usable PWM channel is drawn: renderPwm turns it off on every redraw.)
function noticePwmTakeover(maestro, vars) {
  const ch = maestro.model.pwmChannel;
  if (!pwm.on || performance.now() - pwm.since < LEAVE_ALONE_MS) return;
  const { target } = vars.channels[ch];
  if (target === 0) return;
  pwm.on = false;
  log(`PWM off: channel ${ch}'s target was set to ${us(target)} (by a script, a sequence or another program), which turns PWM off`);
  showPwm(ch);
}

// A servo's slider text: its position, or "off (…)" while its On box is clear.
const sliderText = (en, sl) => (en.checked ? us(+sl.value) : `off (${us(+sl.value)})`);
// A target as the slider shows it: inside the channel's limits (kept on the slider).
const onSlider = (sl, target) => clamp(target, +sl.dataset.lo, +sl.dataset.hi);

// Each control starts from the Maestro's current target, so connecting never moves a servo.
export function wire({ maestro, settings, vars }) {
  const servos = servoChannels(settings);
  for (const c of servos) {
    const ch = c.ch, [lo, hi] = targetLimits(c);
    const en = $(`en${ch}`), sl = $(`sl${ch}`), val = $(`val${ch}`), nb = $(`center${ch}`);
    const show = () => { val.textContent = sliderText(en, sl); };
    sl.dataset.lo = lo; sl.dataset.hi = hi;
    const { target } = vars.channels[ch];
    if (target) { en.checked = true; sl.value = onSlider(sl, target); }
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
  wirePwm(maestro, settings);
  update({ maestro, settings, vars });
}

// Show the latest status read: each Output's level, each Input's reading, each servo's position,
// speed and accel; and move each servo's slider and On box to its current target unless it is
// being used.
export function update({ maestro, settings, vars }) {
  noticePwmTakeover(maestro, vars);
  for (const c of channelsIn(settings, "Output"))
    $(`ostate${c.ch}`).textContent = pwmLabel(maestro, c.ch) ?? outputLevel(vars.channels[c.ch].target);
  for (const { ch } of channelsIn(settings, "Input"))
    $(`live-in${ch}`).textContent = inputText(maestro, ch, vars.channels[ch].position);
  for (const { ch } of servoChannels(settings)) {
    const { position, speed, accel } = vars.channels[ch];
    $(`live-pos${ch}`).textContent = us(position);
    $(`live-spd${ch}`).textContent = speed;
    $(`live-acc${ch}`).textContent = accel;
  }
  for (const { ch } of servoChannels(settings)) {
    const en = $(`en${ch}`), sl = $(`sl${ch}`);
    if (!en || performance.now() - (touched.get(ch) ?? -Infinity) < LEAVE_ALONE_MS) continue;
    const { target } = vars.channels[ch];
    const on = target !== 0;
    if (on === en.checked && (!on || +sl.value === onSlider(sl, target))) continue;
    en.checked = on;
    if (on) sl.value = onSlider(sl, target);
    sl.disabled = $(`center${ch}`).disabled = !on;
    $(`val${ch}`).textContent = sliderText(en, sl);
  }
}
