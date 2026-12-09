// The Maestro's identity and its device-wide stored settings (serial, timing), with Save.

import { SERIAL_MODES, USER_GUIDE, isDetectBaud, spbrgToBps, bpsToSpbrg, clamp } from "./maestro.js";
import { $, esc, hex, table, log, report, help, DETECT_BAUD_WARNING } from "./ui.js";

// A link to a section of Pololu's user's guide, opened in a new tab.
const guide = (section, title) =>
  `<a href="${USER_GUIDE}#${section}" target="_blank" rel="noopener">${section} ${title}</a>`;

// Device settings the page edits, in display units: key, label, unit, range and step, and how
// a display value maps to the stored one. Timing fields come from the model file.
const FIELDS = [
  { key: "fixedBaud", label: "Fixed baud rate", unit: "bps", lo: 0, hi: 250000, step: 1,
    fromStored: (d) => spbrgToBps(d.spbrg), toStored: (v) => ({ spbrg: bpsToSpbrg(v) }),
    snap: (v) => (v < 184 ? 0 : spbrgToBps(bpsToSpbrg(Math.round(v)))) },
  { key: "serialTimeout", label: "Serial timeout", unit: "ms, 0 = off", lo: 0, hi: 655350, step: 10,
    fromStored: (d) => d.serialTimeout * 10, toStored: (v) => ({ serialTimeout: Math.round(v / 10) }),
    snap: (v) => Math.round(v / 10) * 10 },
  { key: "deviceNumber", label: "Serial device number", unit: "", lo: 0, hi: 127, step: 1,
    fromStored: (d) => d.deviceNumber, toStored: (v) => ({ deviceNumber: v }), snap: Math.round },
  { key: "miniSscOffset", label: "Mini SSC offset", unit: "", lo: 0, hi: 254, step: 1,
    fromStored: (d) => d.miniSscOffset, toStored: (v) => ({ miniSscOffset: v }), snap: Math.round },
];
const CHECKS = [
  { key: "enableCrc", label: "Serial CRC required" },
  { key: "neverSuspend", label: "Never sleep (ignore USB suspend)" },
];

const numberBox = (id, f, value) =>
  `<input type="number" id="${id}" min="${f.lo}" max="${f.hi}" step="${f.step}" value="${value}" aria-label="${f.label}">`;

// The device settings shown as check boxes: every model's, then the model's own (all 0 or 1).
const checks = (model) => [...CHECKS, ...model.deviceParams];

export function render({ maestro, settings }) {
  const d = settings.device, timing = maestro.model.timing;
  const rows = [
    ["Serial mode", `<select id="dev-serialMode" aria-label="Serial mode">` +
      SERIAL_MODES.map((m, i) => `<option value="${i}"${i === d.serialMode ? " selected" : ""}>${m}</option>`).join("") + "</select>"],
    ...FIELDS.map(f => [f.label + (f.unit ? ` (${f.unit})` : ""), numberBox(`dev-${f.key}`, f, f.fromStored(d))]),
    ...checks(maestro.model).map(c => [c.label, `<input type="checkbox" id="dev-${c.key}"${d[c.key] ? " checked" : ""} aria-label="${c.label}">`]),
    ...timing.fields.map(f => [f.label, numberBox(`dev-t-${f.key}`, f, d.timing[f.key])]),
    ["Period between pulses", `<span id="dev-period"></span>`],
    // SCRIPT_DONE is stored: whether the script runs at startup, not whether it runs now.
    ["Script", `${settings.scriptDone ? "doesn't run" : "runs"} at startup, CRC 0x${hex(settings.scriptCrc)} (Script tab)`],
  ];
  // First on the Settings tab, so it opens with this fold, as the Script and Sequences tabs do.
  return help("About settings",
    '<p class="note">Settings are stored on the Maestro and written only when you click a <b>Save</b> or ' +
    "<b>Apply</b> button here (SET_PARAMETER 0x82, then REINITIALIZE 0x90). The Status and Sequences tabs " +
    "only send live commands: targets (SET_TARGET 0x85), always inside each channel's stored min and max, " +
    "and on a Mini Maestro, the PWM output (SET_PWM 0x8A). They never change stored settings.</p>" +
    '<p class="note"><b>Serial mode</b> says where the Maestro takes serial commands from, and what its ' +
    "TX and RX pins do. Over USB the Maestro shows up as two virtual serial ports, the <i>Command Port</i> " +
    "and the <i>TTL Port</i>. This page uses neither: it talks to the Maestro over native USB, which " +
    "works in every mode.</p><ul class=\"note\">" +
    "<li><b>USB Dual Port</b>: commands come from a program on the computer through the Command Port. The " +
    "TTL Port is a separate USB-to-serial adapter: bytes the computer sends it go out of TX, and bytes " +
    "arriving on RX go to the computer, not read as commands. The computer's program sets that port's " +
    "baud rate.</li>" +
    "<li><b>USB Chained</b>: the Command Port both sends commands to this Maestro and sends the same " +
    "bytes out of TX, so one serial line can carry them on to more Maestros or other devices. Bytes " +
    "arriving on RX go to the computer, not read as commands. The baud rate is the one the program opens " +
    "the Command Port with.</li>" +
    "<li><b>UART, detect baud rate</b>: commands come in on RX from a microcontroller or another Maestro " +
    "(and still through the Command Port), and replies go out of TX. The Maestro learns the baud rate from " +
    "the first byte, which must be 0xAA. Until that byte arrives it sends no servo pulses. This is the " +
    "factory setting.</li>" +
    "<li><b>UART, fixed baud rate</b>: the same, at the <b>Fixed baud rate</b> below, with no 0xAA " +
    "needed first. Used for one Maestro talking to another, or to itself with TX wired to RX " +
    "(<code>samples/mini/07-serial-loopback.txt</code>).</li></ul>" +
    '<p class="note"><b>Serial device number</b> (0–127, factory value 12) is this Maestro\'s address in ' +
    "Pololu's serial protocol, whose commands start 0xAA, then the device number. With several Maestros " +
    "on one serial line, give each a different number, and each acts only on commands carrying its own. " +
    "Pololu's compact protocol has no address, so every Maestro on the line acts on its commands. " +
    "<b>Mini SSC offset</b> does the same job for the Mini SSC protocol: this Maestro answers to Mini SSC " +
    "servo numbers from the offset to the offset plus its channel count, less 1.</p>" +
    `<p class="note">The device settings are explained in Pololu's Maestro user's guide: serial mode, baud rate and timeout in ${guide("5.a", "Serial Settings")}; device number and Mini SSC offset in ${guide("5.c", "Command Protocols")}; CRC in ${guide("5.d", "Cyclic Redundancy Check")}.</p>`) +
    `<h2>${esc(maestro.model.name)}</h2><p>Serial number <b>${esc(maestro.serialNumber)}</b>, ` +
    `firmware ${esc(maestro.firmware)}, INITIALIZED = ${maestro.initialized}</p>` +
    (maestro.model.tested ? "" : `<p class="bad">This app hasn't been tried on a ${esc(maestro.model.name)}; ` +
      "it follows Pololu's USB SDK for it. Please report what works and what doesn't.</p>") +
    "<h3>Device settings (stored)</h3>" + table(["Setting", "Value"], rows) +
    `<div id="dev-baud-warning"${isDetectBaud(d.serialMode) ? "" : " hidden"}>${DETECT_BAUD_WARNING}</div>` +
    '<p><button id="dev-save">Save device settings</button></p>';
}

export function wire({ maestro, settings, save }) {
  const timing = maestro.model.timing;
  const showPeriod = () => {
    const t = Object.fromEntries(timing.fields.map(f => [f.key, +$(`dev-t-${f.key}`).value]));
    $("dev-period").textContent = `${timing.periodMs(t).toFixed(2)} ms`;
  };
  // Clamp and snap each box to a value the Maestro can store, as the channel boxes do.
  const boxes = [...FIELDS.map(f => [$(`dev-${f.key}`), f, f.snap]),
                 ...timing.fields.map(f => [$(`dev-t-${f.key}`), f, Math.round])];
  for (const [box, f, snap] of boxes) {
    box.onfocus = () => { box.dataset.prev = box.value; };
    box.onchange = () => {
      const v = box.value === "" ? NaN : +box.value;
      const n = Number.isFinite(v) ? clamp(snap(clamp(v, f.lo, f.hi)), f.lo, f.hi) : +box.dataset.prev;
      if (String(n) !== box.value) log(`${f.label.toLowerCase()}: ${box.value || "(empty)"} → ${n}`);
      box.value = n;
      showPeriod();
    };
  }
  showPeriod();
  // Warn about detect-baud mode as soon as it's chosen, before it's saved.
  $("dev-serialMode").onchange = () => { $("dev-baud-warning").hidden = !isDetectBaud(+$("dev-serialMode").value); };

  $("dev-save").onclick = () => {
    const device = { ...settings.device, serialMode: +$("dev-serialMode").value, timing: {} };
    for (const f of FIELDS) Object.assign(device, f.toStored(+$(`dev-${f.key}`).value));
    for (const c of checks(maestro.model)) device[c.key] = $(`dev-${c.key}`).checked ? 1 : 0;
    for (const f of timing.fields) device.timing[f.key] = +$(`dev-t-${f.key}`).value;
    if (Object.keys(device).every(k => k === "timing" || device[k] === settings.device[k]) &&
        timing.fields.every(f => device.timing[f.key] === settings.device.timing[f.key]))
      return report("device settings: nothing changed to save");
    return save("device settings saved", null, () => maestro.saveDeviceSettings(device));
  };
}
