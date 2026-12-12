// The Maestro's stored settings and the units people edit them in: encodings, limits and what
// each mode stores, from Pololu's USB SDK (Maestro/Usc, MIT license) and user's guide. No USB
// or page code here, so the panels and the settings and sequence files can use it without
// the device. maestro.js reads and writes these over USB.

// A number in hex, upper case, padded to digits (no "0x"): hex(0xdedc) is "DEDC". Here, not in
// ui.js, so the modules with no page code can use it; ui.js passes it on.
export const hex = (n, digits = 4) => n.toString(16).toUpperCase().padStart(digits, "0");

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Pololu's Maestro Servo Controller User's Guide, every section on one page. Link to a
// section with USER_GUIDE + "#5.a".
export const USER_GUIDE = "https://www.pololu.com/docs/0j40/all";

// What each serial mode does: user's guide, section 5.a Serial Settings.
export const SERIAL_MODES = ["USB Dual Port", "USB Chained", "UART, detect baud rate", "UART, fixed baud rate"];
// In this mode (the factory default) the Maestro sends no servo pulses until it has detected
// the baud rate from a 0xAA byte on its RX pin; meanwhile its yellow LED blinks slowly (user's
// guide 1.c). Targets are still accepted and reported, and outputs still work (measured on a
// Mini Maestro 18: no pulses on a Servo channel, Output High and Low fine).
const SERIAL_MODE_DETECT_BAUD = 2;   // SERIAL_MODES[2]
export const isDetectBaud = (serialMode) => serialMode === SERIAL_MODE_DETECT_BAUD;

// ---- Device settings ----

// The fixed baud rate is stored as SPBRG for a 12 MHz clock (SDK convertBpsToSpbrg and
// convertSpbrgToBps, rounding included). 0 means no fixed rate.
export const spbrgToBps = (spbrg) => spbrg ? Math.floor((12e6 + Math.floor((spbrg + 1) / 2)) / (spbrg + 1)) : 0;
export const bpsToSpbrg = (bps) => bps ? Math.floor((12e6 - Math.floor(bps / 2)) / bps) : 0;

// ---- Channel settings ----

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
export const PWM_MAX_PERIOD = 16384;
export const pwmOnTimeStep = (period) => period <= 1024 ? 1 : period <= 4096 ? 4 : 16;
export const PWM_UNITS_PER_US = 48;

// Inputs: the position of an Input channel is its reading, 0–1023 for 0–5 V (user's guide).
// On channels with digital-only inputs (Mini 18 and 24, channel 12 and up) it is 1023 for high
// and 0 for low (measured on a Mini 18, channel 15 driven by an Output); high from halfway up.
export const inputVolts = (position) => position * 5 / 1023;
export const isInputHigh = (position) => position >= 512;

// The error register's bits (user's guide 4.e), as each status read reports them.
export const ERROR_BITS = [
  "serial signal error", "serial overrun", "serial buffer full", "serial CRC error", "serial protocol error",
  "serial timeout", "script stack error", "script call stack error", "script program counter error",
];
// The names of the bits set in errors, in bit order.
export const errorNames = (errors) => ERROR_BITS.filter((_, bit) => errors & (1 << bit));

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
