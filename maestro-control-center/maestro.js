// Pololu Maestro native USB protocol over WebUSB. No page code here.
//
// Requests, parameter IDs and encodings follow Pololu's USB SDK (Maestro/Usc, MIT license);
// docs/maestro-usb-protocol.md says which were measured on a Micro Maestro 6 or a Mini Maestro 18.
// tools/maestro_usb.py holds the same constants for the Python tools; keep them in sync.
// Everything that differs between Maestro models is in web/models/, one file per model.

import { modelFor, isKnownModel } from "./models/index.js";

export const VENDOR_ID = 0x1ffb;

// A number in hex, upper case, padded to digits (no "0x"): hex(0xdedc) is "DEDC". Here, not in
// ui.js, so this module stays free of page code; ui.js passes it on.
export const hex = (n, digits = 4) => n.toString(16).toUpperCase().padStart(digits, "0");

const REQUEST = {
  GET_PARAMETER: 0x81, SET_PARAMETER: 0x82, SET_TARGET: 0x85, SET_PWM: 0x8a, REINITIALIZE: 0x90,
  ERASE_SCRIPT: 0xa0, WRITE_SCRIPT: 0xa1, SET_SCRIPT_DONE: 0xa2, RESTART_SCRIPT_AT_SUBROUTINE: 0xa3,
  RESTART_SCRIPT_AT_SUBROUTINE_WITH_PARAMETER: 0xa4, RESTART_SCRIPT: 0xa5,
};
// SET_SCRIPT_DONE's wValue (SDK Usc_protocol.cs).
const SCRIPT_RUN = 0, SCRIPT_STOP = 1, SCRIPT_STEP = 2;
const QUIT = 0x00, SCRIPT_BLOCK = 16;
// Parameters every model has. Model-specific ones are in the model files.
const PARAM = {
  INITIALIZED: 0, SERIAL_MODE: 3, SERIAL_FIXED_BAUD_RATE: 4, SERIAL_TIMEOUT: 6,
  SERIAL_ENABLE_CRC: 8, SERIAL_NEVER_SUSPEND: 9, SERIAL_DEVICE_NUMBER: 10, SCRIPT_CRC: 22,
  SCRIPT_DONE: 24, SERIAL_MINI_SSC_OFFSET: 25,
};

// Pololu's Maestro Servo Controller User's Guide, every section on one page. Link to a
// section with USER_GUIDE + "#5.a".
export const USER_GUIDE = "https://www.pololu.com/docs/0j40/all";

// What each serial mode does: user's guide, section 5.a Serial Settings.
export const SERIAL_MODES = ["USB Dual Port", "USB Chained", "UART, detect baud rate", "UART, fixed baud rate"];
// In this mode (the factory default) the Maestro sends no servo pulses until it has detected
// the baud rate from a 0xAA byte on its RX pin; meanwhile its yellow LED blinks slowly (user's
// guide 1.c). Targets are still accepted and reported, and outputs still work (measured on a
// Mini Maestro 18: no pulses on a Servo channel, Output High and Low fine).
const SERIAL_MODE_DETECT_BAUD = 2;
export const isDetectBaud = (serialMode) => serialMode === SERIAL_MODE_DETECT_BAUD;

// ---- Device settings (every model) ----

// The stored device settings: [key, parameter, size, lo, hi] (SDK getRange).
// serialTimeout is in units of 10 ms (0 = off); spbrg holds the fixed baud rate (0 = none).
const DEVICE_PARAMS = [
  ["serialMode", PARAM.SERIAL_MODE, 1, 0, 3],
  ["spbrg", PARAM.SERIAL_FIXED_BAUD_RATE, 2, 0, 0xffff],
  ["serialTimeout", PARAM.SERIAL_TIMEOUT, 2, 0, 0xffff],
  ["enableCrc", PARAM.SERIAL_ENABLE_CRC, 1, 0, 1],
  ["neverSuspend", PARAM.SERIAL_NEVER_SUSPEND, 1, 0, 1],
  ["deviceNumber", PARAM.SERIAL_DEVICE_NUMBER, 1, 0, 127],
  ["miniSscOffset", PARAM.SERIAL_MINI_SSC_OFFSET, 1, 0, 254],
];

// The fixed baud rate is stored as SPBRG for a 12 MHz clock (SDK convertBpsToSpbrg and
// convertSpbrgToBps, rounding included). 0 means no fixed rate.
export const spbrgToBps = (spbrg) => spbrg ? Math.floor((12e6 + Math.floor((spbrg + 1) / 2)) / (spbrg + 1)) : 0;
export const bpsToSpbrg = (bps) => bps ? Math.floor((12e6 - Math.floor(bps / 2)) / bps) : 0;

// DEVICE_PARAMS plus the model's own device settings (ENABLE_PULLUPS on the Mini 24).
const deviceParams = (model) => [...DEVICE_PARAMS, ...model.deviceParams.map(p => [p.key, p.id, p.size, p.lo, p.hi])];

// Check device settings against their stored ranges and the model's timing fields.
function deviceWrites(model, device) {
  const writes = [];
  for (const [key, id, size, lo, hi] of deviceParams(model)) {
    const v = device[key];
    if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${key} must be ${lo}–${hi}, not ${v}`);
    writes.push([id, size, v]);
  }
  for (const f of model.timing.fields) {
    const v = device.timing[f.key];
    if (!Number.isInteger(v) || v < f.lo || v > f.hi) throw new Error(`${f.label.toLowerCase()} must be ${f.lo}–${f.hi}, not ${v}`);
  }
  return [...writes, ...model.timing.writes(device.timing)];
}

// ---- Channel settings: stored values and the units people edit ----

// Each channel's settings block starts at parameter 30 + 9 × channel: [name, offset, size].
const BLOCK = [["home", 0, 2], ["min", 2, 1], ["max", 3, 1], ["neutral", 4, 2],
               ["range", 6, 1], ["speed", 7, 1], ["accel", 8, 1]];
const channelBase = (ch) => 30 + 9 * ch;

// Stored home: 0 = off, 1 = ignore, anything else = go to that target in quarter-µs.
export const HOME_OFF = 0, HOME_IGNORE = 1;

// Speed is stored as one byte, (mantissa << 3) | exponent, meaning mantissa × 2^exponent
// (SDK normalSpeedToExponentialSpeed), so values above 31 lose their low bits.
const speedToByte = (v) => {
  let e = 0;
  while (v >= 32 && e < 7) { v >>= 1; e++; }
  return v >= 32 ? 0xff : (v << 3) | e;
};
const byteToSpeed = (b) => (b >> 3) << (b & 7);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// The servo settings people edit, in display units, with the stored encoding of each:
// decode(stored) gives the display value, encode(display) the stored one. lo, hi and step
// are the display range and the step the Maestro can store.
// Min and max: one byte each, units of 64 quarter-µs (16 µs). Neutral: quarter-µs.
// Range: one byte, units of 127 quarter-µs (31.75 µs), 1–50 (SDK). Speed 0–3968. Accel 0–255.
export const SERVO_FIELDS = [
  { key: "min", label: "Min", unit: "µs", lo: 16, hi: 4080, step: 16,
    decode: (r) => r * 16, encode: (v) => Math.round(v / 16) },
  { key: "max", label: "Max", unit: "µs", lo: 16, hi: 4080, step: 16,
    decode: (r) => r * 16, encode: (v) => Math.round(v / 16) },
  { key: "neutral", label: "Neutral", unit: "µs", lo: 16, hi: 4080, step: 0.25,
    decode: (q) => q / 4, encode: (v) => Math.round(v * 4) },
  { key: "range", label: "Range", unit: "µs", lo: 31.75, hi: 1587.5, step: 31.75,
    decode: (r) => r * 127 / 4, encode: (v) => Math.round(v * 4 / 127) },
  { key: "speed", label: "Speed", unit: "", lo: 0, hi: 3968, step: 1,
    decode: byteToSpeed, encode: (v) => speedToByte(Math.round(v)) },
  { key: "accel", label: "Accel", unit: "", lo: 0, hi: 255, step: 1,
    decode: (r) => r, encode: (v) => Math.round(v) },
];
// A servo's go-to home position, in µs (stored in quarter-µs).
export const HOME_POSITION = { key: "home", label: "Home position", unit: "µs", lo: 16, hi: 4080, step: 0.25,
  decode: (q) => q / 4, encode: (v) => Math.round(v * 4) };

// The nearest value a field can store: clamped to its range and rounded to its step.
export const snapField = (field, v) => field.decode(field.encode(clamp(v, field.lo, field.hi)));

// Servo Multiplied (Mini Maestros only) is a servo whose pulses come every multiplier × period
// instead of every period; everything else about it is a servo's.
export const isServoMode = (mode) => mode === "Servo" || mode === "Servo Multiplied";

// The settings Pololu's tools store with each mode (SDK fixSettings), as stored values.
// Servo is Pololu's factory servo settings.
const SERVO_SETTINGS = { home: 0, min: 62, max: 125, neutral: 6000, range: 15, speed: 0, accel: 0 };
export const MODE_SETTINGS = {
  Servo: SERVO_SETTINGS,
  "Servo Multiplied": SERVO_SETTINGS,
  Input:  { home: 1, min: 0,  max: 16,  neutral: 1024, range: 15, speed: 0, accel: 0 },
  Output: { home: 0, min: 62, max: 125, neutral: 6000, range: 15, speed: 0, accel: 0 },
};

// A channel's target limits in quarter-µs, from its stored min and max.
export const targetLimits = (c) => [c.min * 64, c.max * 64];

// A channel's stored settings in the units Pololu's SDK and settings files use: min, max,
// neutral, range and home in quarter-µs, speed 0–3968, and homeMode "off", "ignore" or "goto".
export function channelToSdkUnits(c) {
  return {
    mode: c.mode,
    homeMode: c.home === HOME_OFF ? "off" : c.home === HOME_IGNORE ? "ignore" : "goto",
    home: c.home > HOME_IGNORE ? c.home : 0,
    min: c.min * 64, max: c.max * 64, neutral: c.neutral, range: c.range * 127,
    speed: byteToSpeed(c.speed), acceleration: c.accel,
  };
}

// The reverse: stored values for a channel given in SDK units, or throw if one can't be
// stored. Values between the steps the Maestro stores are rounded, and each rounding is
// added to notes.
export function channelFromSdkUnits(n, notes = []) {
  const int = (key, lo, hi) => {
    const v = n[key];
    if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${key} must be a whole number ${lo}–${hi}, not ${v}`);
    return v;
  };
  const stepped = (key, step, lo, hi) => {
    const v = int(key, lo * step, hi * step), r = Math.round(v / step);
    if (r * step !== v) notes.push(`${key} ${v} is stored as ${r * step}`);
    return r;
  };
  const stored = {
    min: stepped("min", 64, 0, 255),
    max: stepped("max", 64, 0, 255),
    neutral: int("neutral", 0, 32440),
    range: stepped("range", 127, 1, 50),
    speed: speedToByte(int("speed", 0, 3968)),
    accel: int("acceleration", 0, 255),
  };
  if (byteToSpeed(stored.speed) !== n.speed) notes.push(`speed ${n.speed} is stored as ${byteToSpeed(stored.speed)}`);
  if (!(stored.min < stored.max)) throw new Error("min must be below max");
  stored.home = n.homeMode === "off" ? HOME_OFF : n.homeMode === "ignore" ? HOME_IGNORE
    : n.homeMode === "goto" ? int("home", 2, 32440)
    : (() => { throw new Error(`home mode must be off, ignore or goto, not ${n.homeMode}`); })();
  return stored;
}

// Outputs: Pololu's user's guide says a target below 6000 (1500 µs) drives the pin low and
// 6000 or more drives it high. High was measured at 8000, low at 3968 (the Output min).
export const OUTPUT_HIGH_TARGET = MODE_SETTINGS.Output.max * 64;   // 8000
export const isOutputHigh = (target) => target >= 6000;

// The Mini Maestros' hardware PWM output (user's guide 4.a): on time and period in units of
// 1/48 µs; the period is at most 16384. The step the hardware can set grows with the period:
// on time in steps of 1 up to a period of 1024, 4 up to 4096, 16 above. 1020, 4080 and 16320
// are Pololu's recommended periods: they allow both 0% and 100% (1024, 4096 and 16384 don't).
export const PWM_PERIODS = [1020, 4080, 16320];
const PWM_MAX_PERIOD = 16384;
export const pwmOnTimeStep = (period) => period <= 1024 ? 1 : period <= 4096 ? 4 : 16;
export const PWM_UNITS_PER_US = 48;

// Inputs: the position of an Input channel is its reading, 0–1023 for 0–5 V (user's guide).
// On channels with digital-only inputs (Mini 18 and 24, channel 12 and up) it is 1023 for high
// and 0 for low (measured on a Mini 18, channel 15 driven by an Output); high from halfway up.
export const inputVolts = (position) => position * 5 / 1023;
export const isInputHigh = (position) => position >= 512;

// Convert servo settings in display units ({min, max, neutral, range, speed, accel}) plus a
// stored home (HOME_OFF, HOME_IGNORE or a go-to target in quarter-µs) to stored values,
// or throw if one is out of range.
export function encodeServoSettings(values, home) {
  const raw = { home };
  for (const f of SERVO_FIELDS) {
    const v = values[f.key];
    if (!Number.isFinite(v) || v < f.lo || v > f.hi) throw new Error(`${f.label.toLowerCase()} must be ${f.lo}–${f.hi}`);
    raw[f.key] = f.encode(v);
  }
  const [lo, hi] = targetLimits(raw);
  if (!(raw.min < raw.max)) throw new Error("min must be below max");
  if (!(raw.neutral >= lo && raw.neutral <= hi)) throw new Error("neutral must be between min and max");
  if (!Number.isInteger(home) || home < 0) throw new Error("home is not set");
  if (home > HOME_IGNORE && !(home >= lo && home <= hi)) throw new Error("the home position must be between min and max");
  return raw;
}

// ---- The device ----

export class Maestro {
  #device;
  #queue = Promise.resolve();
  #pendingTargets = new Map();
  #flush = null;               // the queued operation that sends #pendingTargets, if any
  #pendingPwm = null;          // the latest [onTime, period] not yet sent
  #pwmFlush = null;            // the queued operation that sends it, if any

  // device: an opened WebUSB USBDevice. log: function for progress messages.
  constructor(device, { log }) {
    this.#device = device;
    this.log = log;
    this.model = modelFor(device.productId);
    this.settings = null;      // the stored settings last read, set by readSettings()
  }

  get device() { return this.#device; }
  get known() { return isKnownModel(this.model); }   // a Maestro model this app knows
  get serialNumber() { return this.#device.serialNumber; }
  get firmware() {
    const d = this.#device;
    return `${d.deviceVersionMajor}.${d.deviceVersionMinor}${d.deviceVersionSubminor}`;
  }

  // Every public method runs as one operation: the next starts only when the last has ended,
  // so a multi-transfer save is never interleaved with a status read or a slider move.
  #run(fn) {
    const p = this.#queue.then(fn);
    this.#queue = p.catch(() => {});
    return p;
  }

  // For a Maestro this app doesn't know: every operation that needs the model refuses.
  #unsupported() { return Promise.reject(new Error(`${this.model.name} isn't supported`)); }

  // ---- single transfers (only call these inside #run) ----

  async #in(request, length, value = 0, index = 0) {
    const r = await this.#device.controlTransferIn(
      { requestType: "vendor", recipient: "device", request, value, index }, length);
    this.#check(r, request);
    return r.data;
  }

  // An out request, with data (WRITE_SCRIPT) or without; with data, all of it must be written.
  async #out(request, value = 0, index = 0, data = undefined) {
    const r = await this.#device.controlTransferOut({ requestType: "vendor", recipient: "device", request, value, index }, data);
    this.#check(r, request);
    if (data && r.bytesWritten !== data.byteLength)
      throw new Error(`request 0x${hex(request, 2)}: wrote ${r.bytesWritten} of ${data.byteLength} bytes`);
  }

  #check(result, request) {
    if (result.status !== "ok") throw new Error(`request 0x${hex(request, 2)}: ${result.status}`);
  }

  async #getParameter(id, size = 1) {
    const d = await this.#in(REQUEST.GET_PARAMETER, size, 0, id);
    if (d.byteLength !== size) throw new Error(`parameter ${id}: ${d.byteLength} bytes, expected ${size}`);
    return size === 1 ? d.getUint8(0) : d.getUint16(0, true);
  }

  // SET_PARAMETER: wValue is the value, wIndex is (size << 8) | parameter ID. Stored in flash.
  #setParameter(id, size, value) { return this.#out(REQUEST.SET_PARAMETER, value, (size << 8) | id); }

  // Status: one request on the Micro, four on a Mini (see the model files).
  #getVariables() { return this.model.readVariables((request, length) => this.#in(request, length)); }

  // SET_TARGET: wValue is the target in quarter-µs (0 stops a servo's pulses), wIndex the channel.
  #setTarget(ch, quarterUs) { return this.#out(REQUEST.SET_TARGET, quarterUs, ch); }

  // REINITIALIZE applies stored settings. It also turns servo pulses off (measured on channel 0).
  async #reinitialize() {
    await this.#out(REQUEST.REINITIALIZE);
    await new Promise(resolve => setTimeout(resolve, 50));  // the SDK waits 50 ms
    // On a Mini, reinitializing can set performance flags that mean nothing; the SDK reads
    // the variables once to clear them.
    if (this.model.performanceFlags) await this.#getVariables();   // Minis only
  }

  // ---- operations ----

  // Check the device answers, claiming the vendor interface only if this browser needs it.
  // Call once after opening. Returns INITIALIZED.
  connect() {
    return this.#run(async () => {
      try {
        const v = await this.#getParameter(PARAM.INITIALIZED);
        this.log("GET_PARAMETER worked without claiming an interface");
        return v;
      } catch (e) {
        if (!this.model.vendorInterface) throw e;
        this.log(`GET_PARAMETER without a claimed interface failed: ${e}`);
        await this.#device.claimInterface(this.model.vendorInterface);
        this.log(`claimed interface ${this.model.vendorInterface}; retrying`);
        return this.#getParameter(PARAM.INITIALIZED);
      }
    });
  }

  close() {
    this.#pendingTargets.clear();
    return this.#run(() => this.#device.close());
  }

  getVariables() { return this.#run(() => this.#getVariables()); }

  // Send a target soon. Slider moves come faster than USB transfers, so only the latest
  // target per channel is sent. Returns a promise that settles once it has been sent.
  setTargetSoon(ch, quarterUs) {
    this.#pendingTargets.set(ch, quarterUs);
    if (!this.#flush) {
      this.#flush = this.#run(async () => {
        this.#flush = null;
        try {
          while (this.#pendingTargets.size) {
            const [c, q] = this.#pendingTargets.entries().next().value;
            this.#pendingTargets.delete(c);
            await this.#setTarget(c, q);
          }
        } catch (e) {
          this.#pendingTargets.clear();
          throw e;
        }
      });
    }
    return this.#flush;
  }

  // Set the PWM output (Mini Maestros only): on time 0–period and period 1–16384, in units of
  // 1/48 µs (SET_PWM: wValue on time, wIndex period, as the SDK's setPWM sends them). The
  // channel must be in Output mode. Like setTargetSoon, only the latest setting is sent.
  setPwmSoon(onTime, period) {
    if (this.model.pwmChannel === undefined) return this.#noPwm();
    if (!(Number.isInteger(period) && period >= 1 && period <= PWM_MAX_PERIOD))
      return Promise.reject(new Error(`PWM period must be 1–${PWM_MAX_PERIOD}, not ${period}`));
    if (!(Number.isInteger(onTime) && onTime >= 0 && onTime <= period))
      return Promise.reject(new Error(`PWM on time must be 0–${period}, not ${onTime}`));
    this.#pendingPwm = [onTime, period];
    if (!this.#pwmFlush) {
      this.#pwmFlush = this.#run(async () => {
        this.#pwmFlush = null;
        if (!this.#pendingPwm) return;      // disablePwm() came after it
        const [on, per] = this.#pendingPwm;
        this.#pendingPwm = null;
        await this.#out(REQUEST.SET_PWM, on, per);
      });
    }
    return this.#pwmFlush;
  }

  #noPwm() { return Promise.reject(new Error(`the ${this.model.name} has no PWM output`)); }

  // Turn the PWM output off, as the SDK's disablePWM does: target 0 on the PWM channel.
  disablePwm() {
    if (this.model.pwmChannel === undefined) return this.#noPwm();
    this.#pendingPwm = null;
    return this.setTargetSoon(this.model.pwmChannel, 0);
  }

  // Read the stored settings, keep them in this.settings and return them:
  //   device: the DEVICE_PARAMS values and the model's deviceParams, plus timing (the
  //   model's timing fields);
  //   scriptCrc; scriptDone, the stored SCRIPT_DONE: true if the script does NOT run at startup
  //   (whether it's running now is GET_VARIABLES' scriptDone);
  //   channels: each channel's mode and settings block, as stored (see SERVO_FIELDS,
  //   targetLimits and channelToSdkUnits for their units).
  readSettings() {
    if (!this.known) return this.#unsupported();
    return this.#run(async () => {
      const p = (id, size) => this.#getParameter(id, size);
      const device = {};
      for (const [key, id, size] of deviceParams(this.model)) device[key] = await p(id, size);
      device.timing = await this.model.timing.read(p);
      const settings = {
        device,
        scriptCrc: await p(PARAM.SCRIPT_CRC, 2),
        scriptDone: !!(await p(PARAM.SCRIPT_DONE)),
        channels: [],
      };
      const modes = await this.model.readModes(p);
      for (let ch = 0; ch < this.model.channels; ch++) {
        const base = channelBase(ch), c = { ch, mode: modes[ch] };
        for (const [name, off, size] of BLOCK) c[name] = await p(base + off, size);
        settings.channels.push(c);
      }
      this.settings = settings;
      return settings;
    });
  }

  // Write stored settings ([id, size, value] each), reinitialize and read them back. Then send
  // back the targets REINITIALIZE cleared: after(ch) gives the channel as it will be once
  // saved ({mode, min, max}, stored values), or null to leave it off. Every value is checked
  // before anything is written, so a bad value never leaves the flash half-written.
  // When the script runs at startup, REINITIALIZE starts it (measured on the Mini 18), and the
  // script sets the targets it wants at once; sending the old ones back would undo that, so
  // they're left as the board leaves them, as at power-up.
  async #writeSettings(writes, after) {
    for (const [id, size, value] of writes)
      if (!(Number.isInteger(value) && value >= 0 && value < 2 ** (8 * size)))
        throw new Error(`parameter ${id}: ${value} doesn't fit in ${size} byte(s); nothing written`);
    this.#pendingTargets.clear();
    const before = await this.#getVariables();
    for (const [id, size, value] of writes) await this.#setParameter(id, size, value);
    await this.#reinitialize();
    try {
      for (const [id, size, value] of writes) {
        const got = await this.#getParameter(id, size);
        if (got !== value) throw new Error(`parameter ${id} read back ${got}, expected ${value}`);
      }
    } finally {
      const scriptDone = writes.find(([id]) => id === PARAM.SCRIPT_DONE)?.[2] ?? (this.settings?.scriptDone === false ? 0 : 1);
      if (scriptDone !== 0)
        for (const [ch, { target }] of before.channels.entries()) {
          const c = after(ch);
          if (!target || !c || c.mode === "Input") continue;
          const [lo, hi] = targetLimits(c);
          await this.#setTarget(ch, clamp(target, lo, hi));
        }
    }
  }

  #current(ch) { return this.settings.channels[ch]; }

  // Save one channel's whole settings block (stored values, e.g. from encodeServoSettings).
  saveChannelSettings(ch, raw) {
    const base = channelBase(ch);
    return this.#run(() => this.#writeSettings(BLOCK.map(([name, off, size]) => [base + off, size, raw[name]]),
      (c) => c === ch ? { mode: this.#current(ch).mode, ...raw } : this.#current(c)));
  }

  // Save only a channel's home (stored value).
  saveHome(ch, home) {
    return this.#run(() => this.#writeSettings([[channelBase(ch), 2, home]], (c) => this.#current(c)));
  }

  // Change a channel's mode: its settings block, then the model's mode parameters.
  // overrides (stored values, e.g. from encodeServoSettings, or {home}) replace the mode's
  // default settings. The changed channel is left off afterward.
  saveMode(ch, mode, overrides = {}) {
    return this.#run(async () => {
      const modes = this.settings.channels.map(c => c.ch === ch ? mode : c.mode);
      const s = { ...MODE_SETTINGS[mode], ...overrides }, base = channelBase(ch);
      await this.#writeSettings([...BLOCK.map(([name, off, size]) => [base + off, size, s[name]]),
        ...this.model.modeWrites(modes)], (c) => c === ch ? null : this.#current(c));
    });
  }

  // Save the device settings (see readSettings for their keys and units).
  saveDeviceSettings(device) {
    return this.#run(() => this.#writeSettings(deviceWrites(this.model, device), (c) => this.#current(c)));
  }

  // Save device settings and every channel's mode and settings block in one go, as when
  // loading a settings file. channels: [{mode, home, min, max, …}] in stored values, one per
  // channel. Afterward each channel that was on is sent back to its target, unless its mode
  // changed or the script runs at startup (see #writeSettings). The script and whether it runs
  // are never changed here.
  saveAll(device, channels) {
    return this.#run(async () => {
      if (channels.length !== this.model.channels)
        throw new Error(`expected ${this.model.channels} channels, got ${channels.length}; nothing written`);
      for (const c of channels)
        if (!this.model.modes.includes(c.mode)) throw new Error(`${this.model.name} has no ${c.mode} mode; nothing written`);
      const blocks = channels.flatMap((c, ch) => BLOCK.map(([name, off, size]) => [channelBase(ch) + off, size, c[name]]));
      await this.#writeSettings([...deviceWrites(this.model, device), ...blocks, ...this.model.modeWrites(channels.map(c => c.mode))],
        (ch) => channels[ch].mode === this.#current(ch).mode ? channels[ch] : null);
    });
  }

  // ---- Scripts ----
  // docs/maestro-script-bytecode.md describes the bytecode and this upload; the requests follow
  // the SDK (Usc.cs setUscSettings, eraseScript, setSubroutines, writeScript). The Maestro
  // can't send a script back: SCRIPT_CRC is the only way to tell what's on it.

  // WRITE_SCRIPT: 16 bytes at block index (wIndex) first, first + 1, …; a short last block is
  // padded with 0xFF, erased flash, as the SDK does.
  async #writeScriptBlocks(bytes, first) {
    for (let i = 0; i * SCRIPT_BLOCK < bytes.length; i++) {
      const block = new Uint8Array(SCRIPT_BLOCK).fill(0xff);
      block.set(bytes.slice(i * SCRIPT_BLOCK, (i + 1) * SCRIPT_BLOCK));
      await this.#out(REQUEST.WRITE_SCRIPT, 0, first + i, block);
    }
  }

  // Whether the Maestro's SCRIPT_CRC (from the last readSettings) matches a compiled script.
  hasScript(compiled) {
    return this.settings?.scriptCrc === compiled.crc;
  }

  // Upload a script from compileScript(source, { mini: model.script.mini }). Stops the running
  // script, erases the old one, writes the subroutine table (just past the script area) and
  // the bytecode, with a QUIT after it when there's room, then sets SCRIPT_CRC and
  // reinitializes. Reinitializing turns servo pulses off; if the Maestro is set to run its
  // script at startup (SCRIPT_DONE 0), the new script starts, otherwise it stays stopped.
  // Everything is checked before the old script is erased.
  uploadScript(compiled) {
    if (!this.known) return this.#unsupported();
    return this.#run(async () => {
      const limits = this.model.script;
      if (compiled.mini !== limits.mini)
        throw new Error(`this script was compiled for ${compiled.mini ? "a Mini" : "the Micro"} Maestro, not the ${this.model.name}; nothing written`);
      if (compiled.bytecode.length > limits.maxBytes)
        throw new Error(`the script is ${compiled.bytecode.length} bytes; the ${this.model.name} holds ${limits.maxBytes}; nothing written`);
      if (compiled.subroutineTable.length !== 256) throw new Error("the subroutine table must be 256 bytes; nothing written");
      if (!Number.isInteger(compiled.crc) || compiled.crc < 0 || compiled.crc > 0xffff) throw new Error("bad script CRC; nothing written");

      const code = compiled.bytecode.length < limits.maxBytes ? [...compiled.bytecode, QUIT] : [...compiled.bytecode];
      this.#pendingTargets.clear();
      await this.#out(REQUEST.SET_SCRIPT_DONE, SCRIPT_STOP);
      await this.#out(REQUEST.ERASE_SCRIPT);
      await this.#writeScriptBlocks(compiled.subroutineTable, limits.subroutineOffsetBlocks);
      await this.#writeScriptBlocks(code, 0);
      await this.#setParameter(PARAM.SCRIPT_CRC, 2, compiled.crc);
      await this.#reinitialize();
      const crc = await this.#getParameter(PARAM.SCRIPT_CRC, 2);
      if (crc !== compiled.crc) throw new Error(`SCRIPT_CRC read back 0x${hex(crc)}, expected 0x${hex(compiled.crc)}`);
      if (this.settings) this.settings.scriptCrc = crc;
      this.log(`uploaded a ${compiled.bytecode.length}-byte script, CRC 0x${hex(crc)}`);
    });
  }

  // Whether the script runs when the Maestro starts up: the stored SCRIPT_DONE parameter, 0 to
  // run, 1 not to. Saving it reinitializes the Maestro like any setting, so with runs true the
  // script also starts now, and the targets it sets are kept (see #writeSettings).
  saveScriptRunsAtStartup(runs) {
    return this.#run(async () => {
      await this.#writeSettings([[PARAM.SCRIPT_DONE, 1, runs ? 0 : 1]], (c) => this.#current(c));
      if (this.settings) this.settings.scriptDone = !runs;
    });
  }

  // Running the script. These change only whether it runs now, not SCRIPT_DONE, which says
  // whether it runs at startup.
  stopScript() { return this.#run(() => this.#out(REQUEST.SET_SCRIPT_DONE, SCRIPT_STOP)); }
  startScript() { return this.#run(() => this.#out(REQUEST.SET_SCRIPT_DONE, SCRIPT_RUN)); }
  // Run one instruction, then stop.
  stepScript() { return this.#run(() => this.#out(REQUEST.SET_SCRIPT_DONE, SCRIPT_STEP)); }

  // Start the script from the beginning, or from subroutine number (0–127, in definition
  // order), optionally with parameter (-32768–32767) on the stack, as UscCmd does.
  restartScript(subroutine = null, parameter = null) {
    if (subroutine !== null && !(Number.isInteger(subroutine) && subroutine >= 0 && subroutine < 128))
      return Promise.reject(new Error(`subroutine must be 0–127, not ${subroutine}`));
    if (parameter !== null && !(Number.isInteger(parameter) && parameter >= -32768 && parameter <= 32767))
      return Promise.reject(new Error(`parameter must be -32768–32767, not ${parameter}`));
    return this.#run(async () => {
      if (subroutine === null) await this.#out(REQUEST.RESTART_SCRIPT);
      else if (parameter === null) await this.#out(REQUEST.RESTART_SCRIPT_AT_SUBROUTINE, 0, subroutine);
      else await this.#out(REQUEST.RESTART_SCRIPT_AT_SUBROUTINE_WITH_PARAMETER, parameter & 0xffff, subroutine);
      await this.#out(REQUEST.SET_SCRIPT_DONE, SCRIPT_RUN);
    });
  }
}
