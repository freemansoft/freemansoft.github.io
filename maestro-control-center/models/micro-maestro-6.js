// Pololu Micro Maestro 6-Channel USB Servo Controller.
// Values marked "measured" were read from a real board (firmware 1.04); the rest are from
// Pololu's USB SDK (Maestro/Usc). See docs/maestro-usb-protocol.md.

import { SCRIPT_LIMITS } from "../script-compiler.js";

const IO_MASK_C = 16, OUTPUT_MASK_C = 17, SERVOS_AVAILABLE = 1, SERVO_PERIOD = 2;

// Channel ch's bit in IO_MASK_C and OUTPUT_MASK_C: ch for channels 0–3, ch + 2 for 4–5.
const portBit = (ch) => 1 << (ch < 4 ? ch : ch + 2);

export default {
  productId: 0x0089,
  name: "Micro Maestro 6",
  supported: true,
  channels: 6,
  modes: ["Servo", "Input", "Output"],
  vendorInterface: 4,          // class 0xFF, no endpoints (measured; not needed on macOS Chrome)
  // Scripts: memory size and subroutine table position (SDK), for upload; and the language's
  // limits, kept in script-compiler.js (which enforces them) and repeated here:
  // stack 32 numbers, call stack 10 calls, 127 subroutines.
  script: { mini: false, maxBytes: 1024, subroutineOffsetBlocks: 64,
    stack: SCRIPT_LIMITS.micro.stack, callStack: SCRIPT_LIMITS.micro.callStack, subroutines: SCRIPT_LIMITS.micro.subroutines },

  // Channel modes are two bit masks: IO clear = Servo; IO set and OUTPUT clear = Input;
  // both set = Output (measured).
  async readModes(get) {
    const io = await get(IO_MASK_C), out = await get(OUTPUT_MASK_C);
    return Array.from({ length: 6 }, (_, ch) => {
      const bit = portBit(ch);
      return !(io & bit) ? "Servo" : (out & bit ? "Output" : "Input");
    });
  },

  // The parameter writes ([id, size, value]) that store these modes, one per channel.
  modeWrites(modes) {
    let io = 0, out = 0;
    modes.forEach((mode, ch) => {
      if (mode !== "Servo") io |= portBit(ch);
      if (mode === "Output") out |= portBit(ch);
    });
    return [[IO_MASK_C, 1, io], [OUTPUT_MASK_C, 1, out]];
  },

  // Servo timing: how many channels can be servos, and the period, in units of 256/12 µs per
  // servo available. Period µs = value × 256 × servos ÷ 12 (SDK periodToMicroseconds; 156 with
  // 6 servos = 19.97 ms, measured). The keys match the settings file's Channels attributes.
  timing: {
    fields: [
      { key: "servosAvailable", label: "Servos available", lo: 1, hi: 6, step: 1 },
      { key: "servoPeriod", label: "Servo period", lo: 1, hi: 255, step: 1 },
    ],
    async read(get) { return { servosAvailable: await get(SERVOS_AVAILABLE), servoPeriod: await get(SERVO_PERIOD) }; },
    writes: (t) => [[SERVOS_AVAILABLE, 1, t.servosAvailable], [SERVO_PERIOD, 1, t.servoPeriod]],
    periodMs: (t) => t.servoPeriod * 256 * t.servosAvailable / 12 / 1000,
  },

  // GET_VARIABLES reply: 140 bytes (measured; the SDK's protocol.h says 139).
  // Channel n's record is at 98 + 7n: position u16, target u16, speed u16, accel u8.
  decodeVariables(v) {
    const u16 = (o) => v.getUint16(o, true), s16 = (o) => v.getInt16(o, true);
    const stackPointer = v.getUint8(0), callStackPointer = v.getUint8(1);
    return {
      errors: u16(2),
      programCounter: u16(4),
      stack: Array.from({ length: Math.min(stackPointer, 32) }, (_, i) => s16(12 + 2 * i)),
      callStack: Array.from({ length: Math.min(callStackPointer, 10) }, (_, i) => u16(76 + 2 * i)),
      scriptDone: !!v.getUint8(96),
      channels: Array.from({ length: 6 }, (_, ch) => {
        const o = 98 + 7 * ch;
        return { position: u16(o), target: u16(o + 2), speed: u16(o + 4), accel: v.getUint8(o + 6) };
      }),
    };
  },
};
