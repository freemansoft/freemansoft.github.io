// What the Mini Maestro 12, 18 and 24 have in common, from Pololu's USB SDK (Maestro/Usc).
// Not checked on hardware: no Mini Maestro has been tried, so these models are marked
// unsupported until their GET_VARIABLES reply (which differs from the Micro's) is decoded.
// Each model's own values are in its file: mini-maestro-12.js, -18.js and -24.js.

import { SCRIPT_LIMITS } from "../script-compiler.js";

// Channel modes: two bits per channel, four channels per byte, in parameters 12–17
// (CHANNEL_MODES_0_3 … CHANNEL_MODES_20_23). Values from the SDK's ChannelMode enum.
const CHANNEL_MODES_0_3 = 12;
const MODE_VALUES = { "Servo": 0, "Servo Multiplied": 1, "Output": 2, "Input": 3 };
const MODE_NAMES = Object.keys(MODE_VALUES);

// Servo period: 3 bytes in quarter-µs, low byte in parameter 18 and the upper two in 19.
// SERVO_MULTIPLIER (26) is stored as multiplier − 1.
const SERVO_PERIOD_L = 18, SERVO_PERIOD_HU = 19, SERVO_MULTIPLIER = 26;

export function miniMaestro({ productId, name, channels, extraParameters = {} }) {
  return {
    productId,
    name,
    supported: false,
    channels,
    modes: MODE_NAMES,
    // Scripts: memory size and subroutine table position (SDK), for upload; and the language's
    // limits, kept in script-compiler.js (which enforces them) and repeated here:
    // stack 126 numbers, call stack 126 calls, subroutines unlimited.
    script: { mini: true, maxBytes: 8192, subroutineOffsetBlocks: 512,
      stack: SCRIPT_LIMITS.mini.stack, callStack: SCRIPT_LIMITS.mini.callStack, subroutines: SCRIPT_LIMITS.mini.subroutines },
    extraParameters,

    async readModes(get) {
      const modes = [];
      for (let ch = 0; ch < channels; ch++) {
        const byte = await get(CHANNEL_MODES_0_3 + (ch >> 2));
        modes.push(MODE_NAMES[(byte >> ((ch & 3) * 2)) & 3]);
      }
      return modes;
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

    decodeVariables() {
      throw new Error(`${name}: GET_VARIABLES is not decoded yet`);
    },
  };
}
