// Pololu Maestro Control Center settings files: reading, writing, and converting to and from
// what the Maestro stores. No USB or page code here.
//
// The format follows Pololu's USB SDK (Maestro/Usc/ConfigurationFile.cs): XML with a
// <UscSettings version="1"> root. Channel values are in the SDK's units (quarter-µs, speed
// 0–3968). The file also carries things the Maestro doesn't store: channel names,
// sequences (read and written by sequence-file.js), and the script's source.

import { channelToSdkUnits, channelFromSdkUnits, spbrgToBps, bpsToSpbrg, isServoMode } from "./maestro.js";
import { readSequences, sequencesXml } from "./sequence-file.js";

// Serial modes in stored order, as the file names them.
const SERIAL_MODES = ["USB_DUAL_PORT", "USB_CHAINED", "UART_DETECT_BAUD_RATE", "UART_FIXED_BAUD_RATE"];
// Channel modes: the file's names (SDK ChannelMode) and the page's.
const MODE_TO_FILE = { "Servo": "Servo", "Servo Multiplied": "ServoMultiplied", "Output": "Output", "Input": "Input" };
const MODE_FROM_FILE = Object.fromEntries(Object.entries(MODE_TO_FILE).map(([page, file]) => [file.toLowerCase(), page]));
const HOME_TO_FILE = { off: "Off", ignore: "Ignore", goto: "Goto" };

// The SDK's defaults (UscSettings, ChannelSetting), used when a file leaves a value out.
const DEFAULTS = {
  neverSuspend: false, serialMode: 2, fixedBaudRate: 9600, serialTimeout: 0, enableCrc: false,
  serialDeviceNumber: 12, miniSscOffset: 0, scriptDone: true,
};

// ---- Reading ----

// Parse a settings file. Returns {settings, warnings}; throws if it isn't a settings file.
// settings: {neverSuspend, serialMode (0–3), fixedBaudRate (bps), serialTimeout (10 ms),
// enableCrc, serialDeviceNumber, miniSscOffset, enablePullups?, timing {…the Channels
// attributes}, channels [{name, mode, homeMode, home, min, max, neutral, range, speed,
// acceleration}], sequences [{name, frames [{name, duration, targets}]}], script, scriptDone}.
export function parseSettingsFile(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("this file isn't valid XML");
  const root = doc.querySelector("UscSettings");
  if (!root) throw new Error("this isn't a Maestro settings file (no <UscSettings>)");
  const warnings = [];
  const version = root.getAttribute("version");
  if (version === null) warnings.push("The file has no version number, so it might be read incorrectly.");
  else if (version !== "1") warnings.push(`Unrecognized settings file version "${version}".`);

  const element = (name) => [...root.children].find(e => e.tagName === name)?.textContent;
  const number = (text, what, max) => {
    if (text === undefined || text === null) return undefined;
    const t = text.trim();
    if (!/^\d+$/.test(t) || +t > max) { warnings.push(`${what}: invalid value "${text}".`); return undefined; }
    return +t;
  };
  const bool = (text, what) => {
    if (text === undefined) return undefined;
    const t = text.trim().toLowerCase();
    if (t !== "true" && t !== "false") { warnings.push(`${what}: invalid value "${text}".`); return undefined; }
    return t === "true";
  };
  const required = (value, name) => {
    if (value !== undefined) return value;
    warnings.push(`The ${name} setting was missing; using ${DEFAULTS[name]}.`);
    return DEFAULTS[name];
  };

  const serialModeText = element("SerialMode");
  let serialMode;
  if (serialModeText !== undefined) {
    serialMode = SERIAL_MODES.indexOf(serialModeText.trim());
    if (serialMode < 0) {
      warnings.push(`Unknown serial mode "${serialModeText}"; using UART_DETECT_BAUD_RATE, as Control Center does.`);
      serialMode = 2;
    }
  }
  const settings = {
    neverSuspend: required(bool(element("NeverSuspend"), "NeverSuspend"), "neverSuspend"),
    serialMode: required(serialMode, "serialMode"),
    fixedBaudRate: required(number(element("FixedBaudRate"), "FixedBaudRate", 0xffffffff), "fixedBaudRate"),
    serialTimeout: required(number(element("SerialTimeout"), "SerialTimeout", 0xffff), "serialTimeout"),
    enableCrc: required(bool(element("EnableCrc"), "EnableCrc"), "enableCrc"),
    serialDeviceNumber: required(number(element("SerialDeviceNumber"), "SerialDeviceNumber", 255), "serialDeviceNumber"),
    miniSscOffset: required(number(element("SerialMiniSscOffset"), "SerialMiniSscOffset", 255), "miniSscOffset"),
    timing: {},
    channels: [],
    sequences: [],
    script: "",
    scriptDone: DEFAULTS.scriptDone,
  };
  const pullups = bool(element("EnablePullups"), "EnablePullups");
  if (pullups !== undefined) settings.enablePullups = pullups;

  const channelsEl = [...root.children].find(e => e.tagName === "Channels");
  if (!channelsEl) throw new Error("the file has no <Channels> section");
  for (const attr of channelsEl.attributes) {
    const key = attr.name[0].toLowerCase() + attr.name.slice(1);
    const v = number(attr.value, attr.name, 0xffffffff);
    if (v !== undefined) settings.timing[key] = v;
  }
  for (const [i, el] of [...channelsEl.children].filter(e => e.tagName === "Channel").entries()) {
    const a = (name) => el.getAttribute(name) ?? undefined;
    const what = (name) => `Channel ${i} ${name}`;
    const modeText = (a("mode") ?? "").toLowerCase(), homeText = (a("homemode") ?? "").toLowerCase();
    const c = {
      name: a("name") ?? "",
      mode: MODE_FROM_FILE[modeText],
      homeMode: HOME_TO_FILE[homeText] ? homeText : undefined,
      home: number(a("home"), what("home"), 0xffff),
      min: number(a("min"), what("min"), 0xffff),
      max: number(a("max"), what("max"), 0xffff),
      neutral: number(a("neutral"), what("neutral"), 0xffff),
      range: number(a("range"), what("range"), 0xffff),
      speed: number(a("speed"), what("speed"), 0xffff),
      acceleration: number(a("acceleration"), what("acceleration"), 255),
    };
    if (!c.mode) warnings.push(`Channel ${i}: invalid mode "${a("mode")}".`);
    if (!c.homeMode) warnings.push(`Channel ${i}: invalid home mode "${a("homemode")}".`);
    settings.channels.push(c);
  }

  const sequencesEl = [...root.children].find(e => e.tagName === "Sequences");
  if (sequencesEl) settings.sequences = readSequences(sequencesEl, warnings);

  const scriptEl = [...root.children].find(e => e.tagName === "Script");
  if (scriptEl) {
    settings.script = scriptEl.textContent;
    settings.scriptDone = bool(scriptEl.getAttribute("ScriptDone") ?? undefined, "ScriptDone") ?? DEFAULTS.scriptDone;
  } else {
    warnings.push("The file has no <Script> section.");
  }
  return { settings, warnings };
}

// ---- Writing ----

const escapeXml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const capitalize = (key) => key[0].toUpperCase() + key.slice(1);

// Write settings (as parseSettingsFile returns them) in Control Center's layout.
// periodMs is only for the comment Control Center writes after <Channels>.
export function serializeSettingsFile(s, { periodMs } = {}) {
  const lines = [
    "<!--Pololu Maestro servo controller settings file, http://www.pololu.com/catalog/product/1350-->",
    '<UscSettings version="1">',
    `  <NeverSuspend>${s.neverSuspend}</NeverSuspend>`,
    `  <SerialMode>${SERIAL_MODES[s.serialMode]}</SerialMode>`,
    `  <FixedBaudRate>${s.fixedBaudRate}</FixedBaudRate>`,
    `  <SerialTimeout>${s.serialTimeout}</SerialTimeout>`,
    `  <EnableCrc>${s.enableCrc}</EnableCrc>`,
    `  <SerialDeviceNumber>${s.serialDeviceNumber}</SerialDeviceNumber>`,
    `  <SerialMiniSscOffset>${s.miniSscOffset}</SerialMiniSscOffset>`,
  ];
  if (s.enablePullups !== undefined) lines.push(`  <EnablePullups>${s.enablePullups}</EnablePullups>`);
  const timingAttrs = Object.entries(s.timing).map(([k, v]) => ` ${capitalize(k)}="${v}"`).join("");
  lines.push(`  <Channels${timingAttrs}>`);
  if (periodMs !== undefined) lines.push(`    <!--Period = ${+periodMs.toFixed(3)} ms-->`);
  s.channels.forEach((c, i) => {
    lines.push(`    <!--Channel ${i}-->`);
    lines.push(`    <Channel name="${escapeXml(c.name)}" mode="${MODE_TO_FILE[c.mode]}" min="${c.min}" max="${c.max}" ` +
      `homemode="${HOME_TO_FILE[c.homeMode]}" home="${c.home}" speed="${c.speed}" acceleration="${c.acceleration}" ` +
      `neutral="${c.neutral}" range="${c.range}" />`);
  });
  lines.push("  </Channels>");
  lines.push(...sequencesXml(s.sequences));
  lines.push(`  <Script ScriptDone="${s.scriptDone}">${escapeXml(s.script)}</Script>`);
  lines.push("</UscSettings>");
  return lines.join("\r\n") + "\r\n";
}

// ---- Converting ----

// Settings file contents from what the Maestro stores (maestro.readSettings()), plus what only
// a file holds: extras {names, sequences, script}.
export function settingsFromMaestro(stored, extras = {}) {
  const d = stored.device;
  return {
    neverSuspend: !!d.neverSuspend,
    serialMode: d.serialMode,
    fixedBaudRate: spbrgToBps(d.spbrg),
    serialTimeout: d.serialTimeout,
    enableCrc: !!d.enableCrc,
    serialDeviceNumber: d.deviceNumber,
    miniSscOffset: d.miniSscOffset,
    ...(d.enablePullups === undefined ? {} : { enablePullups: !!d.enablePullups }),
    timing: { ...d.timing },
    channels: stored.channels.map((c, ch) => ({ name: extras.names?.[ch] ?? "", ...channelToSdkUnits(c) })),
    sequences: extras.sequences ?? [],
    script: extras.script ?? "",
    scriptDone: stored.scriptDone,
  };
}

// What applying a settings file would store on this model of Maestro: {device, channels} in
// stored values (for maestro.saveAll), with notes about rounding and errors that stop it.
export function settingsToMaestro(s, model) {
  const notes = [], errors = [];
  const missing = model.timing.fields.filter(f => s.timing[f.key] === undefined);
  if (missing.length)
    errors.push(`The file has no ${missing.map(f => capitalize(f.key)).join(" or ")}, so it isn't for a ${model.name}.`);
  if (s.channels.length !== model.channels)
    errors.push(`The file has ${s.channels.length} channels; the ${model.name} has ${model.channels}.`);

  const spbrg = bpsToSpbrg(s.fixedBaudRate);
  if (spbrg > 0xffff) errors.push(`Fixed baud rate ${s.fixedBaudRate} is too low to store.`);
  else if (spbrgToBps(spbrg) !== s.fixedBaudRate) notes.push(`Fixed baud rate ${s.fixedBaudRate} is stored as ${spbrgToBps(spbrg)}.`);
  const device = {
    serialMode: s.serialMode, spbrg, serialTimeout: s.serialTimeout,
    enableCrc: s.enableCrc ? 1 : 0, neverSuspend: s.neverSuspend ? 1 : 0,
    deviceNumber: s.serialDeviceNumber, miniSscOffset: s.miniSscOffset,
    timing: Object.fromEntries(model.timing.fields.map(f => [f.key, s.timing[f.key]])),
  };
  // Pull-ups (Mini 24 only): a file without them leaves them off, as Control Center does.
  if (model.deviceParams.some(p => p.key === "enablePullups")) device.enablePullups = s.enablePullups ? 1 : 0;
  if (device.deviceNumber > 127) errors.push(`Serial device number ${device.deviceNumber} is above 127.`);
  if (device.miniSscOffset > 254) errors.push(`Mini SSC offset ${device.miniSscOffset} is above 254.`);
  for (const f of model.timing.fields) {
    const v = device.timing[f.key];
    if (v !== undefined && (v < f.lo || v > f.hi)) errors.push(`${f.label} ${v} is outside ${f.lo}–${f.hi}.`);
  }

  const channels = s.channels.map((c, ch) => {
    if (!c.mode || !model.modes.includes(c.mode)) {
      errors.push(`Channel ${ch}: the ${model.name} has no ${c.mode ?? "such"} mode.`);
      return null;
    }
    try {
      const chNotes = [];
      const stored = { mode: c.mode, ...channelFromSdkUnits(c, chNotes) };
      notes.push(...chNotes.map(n => `Channel ${ch}: ${n}.`));
      return stored;
    } catch (e) {
      errors.push(`Channel ${ch}: ${e.message}.`);
      return null;
    }
  });
  if ("servosAvailable" in device.timing)
    s.channels.forEach((c, ch) => {
      if (isServoMode(c.mode) && ch >= device.timing.servosAvailable)
        notes.push(`Channel ${ch} is a Servo, but servos available is ${device.timing.servosAvailable}.`);
    });
  return { device, channels, notes, errors };
}
