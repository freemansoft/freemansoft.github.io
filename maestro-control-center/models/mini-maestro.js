// What the Mini Maestro 12, 18 and 24 have in common, from Pololu's USB SDK (Maestro/Usc).
// Values marked "measured" were read from a Mini Maestro 18 (firmware 1.02); the Mini 12 and
// 24 haven't been tried. Each model's own values are in its file: mini-maestro-12.js, -18.js
// and -24.js.

import { SCRIPT_LIMITS } from "../script-compiler.js";
import { SERVO_STATUS_BYTES, servoStatuses } from "./servo-status.js";

// Channel modes: two bits per channel, four channels per byte, in parameters 12–17
// (CHANNEL_MODES_0_3 … CHANNEL_MODES_20_23). Values from the SDK's ChannelMode enum.
const CHANNEL_MODES_0_3 = 12;
const MODE_VALUES = { "Servo": 0, "Servo Multiplied": 1, "Output": 2, "Input": 3 };
const MODE_NAMES = Object.keys(MODE_VALUES);

// Servo period: 3 bytes in quarter-µs, low byte in parameter 18 and the upper two in 19.
// SERVO_MULTIPLIER (26) is stored as multiplier − 1. Factory: 80000 (20 ms), multiplier 1
// (measured).
const SERVO_PERIOD_L = 18, SERVO_PERIOD_HU = 19, SERVO_MULTIPLIER = 26;

// Status takes four requests on a Mini (SDK getVariablesMiniMaestro), where the Micro has one.
const GET_VARIABLES = 0x83, GET_SERVO_SETTINGS = 0x87, GET_STACK = 0x88, GET_CALL_STACK = 0x89;
const VARIABLES_BYTES = 8;

// Performance flags (SDK performanceFlag), by bit, set when the Maestro couldn't keep up.
// GET_VARIABLES reports each one once (the SDK reads variables after REINITIALIZE to clear
// stale ones).
const PERFORMANCE_FLAGS = ["advanced update", "basic update", "period"];

export function miniMaestro({ productId, name, channels, pwmChannel, deviceParams = [], tested = false }) {
  return {
    productId,
    name,
    tested,
    channels,
    modes: MODE_NAMES,
    // Channels below this one read an analog voltage as Inputs; the rest read only high or
    // low (user's guide: the Mini 18 and 24 have digital-only inputs on channels 12 and up).
    analogInputs: Math.min(channels, 12),
    pwmChannel,                 // the one hardware PWM output (SDK disablePWM)
    vendorInterface: 4,         // class 0xFF, no endpoints (measured on the Mini 18)
    performanceFlags: PERFORMANCE_FLAGS,   // the Micro has none
    deviceParams,
    // Scripts: memory size and subroutine table position (SDK), for upload; and the language's
    // limits, kept in script-compiler.js (which enforces them) and repeated here:
    // stack 126 numbers, call stack 126 calls, subroutines unlimited.
    script: { mini: true, maxBytes: 8192, subroutineOffsetBlocks: 512,
      stack: SCRIPT_LIMITS.mini.stack, callStack: SCRIPT_LIMITS.mini.callStack, subroutines: SCRIPT_LIMITS.mini.subroutines },

    async readModes(get) {
      const bytes = [];
      for (let i = 0; i < Math.ceil(channels / 4); i++) bytes.push(await get(CHANNEL_MODES_0_3 + i));
      return Array.from({ length: channels }, (_, ch) => MODE_NAMES[(bytes[ch >> 2] >> ((ch & 3) * 2)) & 3]);
    },

    modeWrites(modes) {
      const bytes = Array(Math.ceil(channels / 4)).fill(0);
      modes.forEach((mode, ch) => { bytes[ch >> 2] |= MODE_VALUES[mode] << ((ch & 3) * 2); });
      return bytes.map((b, i) => [CHANNEL_MODES_0_3 + i, 1, b]);
    },

    // The period in quarter-µs (default 80000 = 20 ms) and the multiplier for Servo
    // Multiplied channels (1–256). Keys match the settings file's Channels attributes.
    timing: {
      fields: [
        { key: "miniMaestroServoPeriod", label: "Servo period (¼ µs)", lo: 1, hi: 0xffffff, step: 1 },
        { key: "servoMultiplier", label: "Servo multiplier", lo: 1, hi: 256, step: 1 },
      ],
      async read(get) {
        return {
          miniMaestroServoPeriod: ((await get(SERVO_PERIOD_HU, 2)) << 8) | (await get(SERVO_PERIOD_L)),
          servoMultiplier: (await get(SERVO_MULTIPLIER)) + 1,
        };
      },
      writes: (t) => [[SERVO_PERIOD_L, 1, t.miniMaestroServoPeriod & 0xff],
                      [SERVO_PERIOD_HU, 2, t.miniMaestroServoPeriod >> 8],
                      [SERVO_MULTIPLIER, 1, t.servoMultiplier - 1]],
      periodMs: (t) => t.miniMaestroServoPeriod / 4000,
    },

    // Status, read with read(request, length) → DataView:
    //   GET_VARIABLES: 8 bytes (measured): stack pointer u8, call stack pointer u8, errors u16,
    //     program counter u16, script done u8, performance flags u8.
    //   GET_SERVO_SETTINGS: a 7-byte status record per channel (126 bytes on the Mini 18,
    //     measured), as in the Micro's reply (servo-status.js).
    //   GET_STACK and GET_CALL_STACK: the stacks, 2 bytes per entry; 0 bytes when empty (measured).
    async readVariables(read) {
      const v = await read(GET_VARIABLES, VARIABLES_BYTES);
      if (v.byteLength !== VARIABLES_BYTES) throw new Error(`GET_VARIABLES: ${v.byteLength} bytes, expected ${VARIABLES_BYTES}`);
      const s = await read(GET_SERVO_SETTINGS, SERVO_STATUS_BYTES * channels);
      if (s.byteLength !== SERVO_STATUS_BYTES * channels)
        throw new Error(`GET_SERVO_SETTINGS: ${s.byteLength} bytes, expected ${SERVO_STATUS_BYTES * channels}`);
      const stack = await read(GET_STACK, 2 * SCRIPT_LIMITS.mini.stack);
      const callStack = await read(GET_CALL_STACK, 2 * SCRIPT_LIMITS.mini.callStack);
      const words = (d, signed) => Array.from({ length: d.byteLength >> 1 },
        (_, i) => signed ? d.getInt16(2 * i, true) : d.getUint16(2 * i, true));
      return {
        bytes: v.byteLength + s.byteLength + stack.byteLength + callStack.byteLength,
        errors: v.getUint16(2, true),
        programCounter: v.getUint16(4, true),
        stack: words(stack, true),
        callStack: words(callStack, false),
        scriptDone: !!v.getUint8(6),
        performanceFlags: v.getUint8(7),
        channels: servoStatuses(s, 0, channels),
      };
    },
  };
}
