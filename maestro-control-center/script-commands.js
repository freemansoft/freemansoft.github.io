// The Maestro scripting language's commands and keywords, for the Script tab's help and the
// command reference in docs/maestro-script-bytecode.md. No page code here.
//
// What each command does and its stack effect follow section 6.b of Pololu's Maestro user's
// guide (https://www.pololu.com/docs/0J40/6.b); the opcodes are from Pololu's compiler (see
// script-compiler.js). Arguments come from the stack, never from the bytecode: "in" lists what
// a command takes, the top of the stack last, and "out" what it leaves. So `4000 0 SERVO`
// pushes 4000 and 0, and SERVO takes them as target (4000) and channel (0).
//
// Every value is a signed 16-bit number. "True" is any nonzero value; commands that give a
// truth value give 1 or 0.

import { OPCODES, MINI_ONLY } from "./script-compiler.js";

// mini: only the Mini Maestros have it (the compiler's list, so the two can't disagree).
const c = (group, name, inn, out, text) =>
  ({ group, name, opcode: OPCODES[name], in: inn, out, text, mini: MINI_ONLY.has(name) });
const unary = (name, text) => c("Math, one argument", name, ["x"], ["result"], text);
const binary = (name, text) => c("Math, two arguments", name, ["a", "b"], ["result"], text);

export const COMMANDS = [
  c("Control", "QUIT", [], [], "Stops the script."),
  c("Control", "RETURN", [], [], "Returns from a subroutine to just after the call."),

  c("Timing", "DELAY", ["ms"], [], "Waits ms milliseconds."),
  c("Timing", "GET_MS", [], ["ms"], "The millisecond timer. It counts up and wraps from 32767 to -32768, so compare times by subtracting."),

  c("Stack", "DEPTH", [], ["count"], "How many numbers are on the stack (before this one)."),
  c("Stack", "DROP", ["x"], [], "Throws away the top number."),
  c("Stack", "DUP", ["x"], ["x", "x"], "Copies the top number."),
  c("Stack", "OVER", ["a", "b"], ["a", "b", "a"], "Copies the number just below the top onto the top."),
  c("Stack", "PICK", ["n"], ["copy"], "Copies the number n places below the top (after n is taken), 0–63. 0 PICK is DUP."),
  c("Stack", "SWAP", ["a", "b"], ["b", "a"], "Swaps the top two numbers."),
  c("Stack", "ROT", ["a", "b", "c"], ["b", "c", "a"], "Moves the third number to the top."),
  c("Stack", "ROLL", ["…", "n"], ["…"], "Moves the number n places below the top (after n is taken) to the top, shifting the ones above it down. 2 ROLL is ROT."),
  c("Stack", "PEEK", ["n"], ["copy"], "Copies the nth number counted from the bottom of the stack (0 is the bottom) to the top."),
  c("Stack", "POKE", ["value", "n"], [], "Takes n, then value, and puts value at the nth place counted from the bottom of the stack (0 is the bottom), replacing what was there. Pololu's table gives −2, +1, but nothing goes back on top: on the Mini 18, `5 7 0 poke` leaves just 7."),

  unary("BITWISE_NOT", "Inverts every bit."),
  unary("LOGICAL_NOT", "1 if x is 0, otherwise 0."),
  unary("NEGATE", "−x."),
  unary("POSITIVE", "1 if x > 0, otherwise 0."),
  unary("NEGATIVE", "1 if x < 0, otherwise 0."),
  unary("NONZERO", "1 if x isn't 0, otherwise 0."),

  binary("PLUS", "a + b."),
  binary("MINUS", "a − b."),
  binary("TIMES", "a × b."),
  binary("DIVIDE", "a ÷ b."),
  binary("MOD", "The remainder of a ÷ b."),
  binary("MIN", "The smaller of a and b."),
  binary("MAX", "The larger of a and b."),
  binary("EQUALS", "1 if a = b, otherwise 0."),
  binary("NOT_EQUALS", "1 if a ≠ b, otherwise 0."),
  binary("LESS_THAN", "1 if a < b, otherwise 0."),
  binary("GREATER_THAN", "1 if a > b, otherwise 0."),
  binary("LOGICAL_AND", "1 if a and b are both nonzero, otherwise 0."),
  binary("LOGICAL_OR", "1 if a or b is nonzero, otherwise 0."),
  binary("BITWISE_AND", "The bits set in both a and b."),
  binary("BITWISE_OR", "The bits set in a or b."),
  binary("BITWISE_XOR", "The bits set in exactly one of a and b."),
  binary("SHIFT_LEFT", "a shifted left by b bits."),
  binary("SHIFT_RIGHT", "a shifted right by b bits."),

  c("Servos and outputs", "SERVO", ["target", "channel"], [], "Sets the channel's target in quarter-µs (4000 = 1 ms, 6000 = 1.5 ms). On an Output channel, below 6000 is low and 6000 or more is high."),
  c("Servos and outputs", "SERVO_8BIT", ["value", "channel"], [], "Sets the channel's target from 0–254, mapped across the channel's neutral ± range, as the Mini SSC serial command does."),
  c("Servos and outputs", "SPEED", ["speed", "channel"], [], "Sets the channel's speed limit, in (0.25 µs)/(10 ms); 0 is no limit."),
  c("Servos and outputs", "ACCELERATION", ["accel", "channel"], [], "Sets the channel's acceleration limit, 0–255; 0 is no limit."),
  c("Servos and outputs", "GET_POSITION", ["channel"], ["position"], "A servo's current position in quarter-µs, or an Input channel's reading, 0–1023 for 0–5 V."),
  c("Servos and outputs", "GET_MOVING_STATE", [], ["moving"], "1 while any servo held back by its speed or acceleration limit is still moving, otherwise 0."),
  c("Servos and outputs", "LED_ON", [], [], "Turns the red LED on."),
  c("Servos and outputs", "LED_OFF", [], [], "Turns the red LED off (it stays on while an error bit is set)."),
  c("Servos and outputs", "PWM", ["on time", "period"], [], "Turns on the PWM output, with the on time and period in units of 1/48 µs."),
  c("Servos and outputs", "SERIAL_SEND_BYTE", ["byte"], [], "Sends the low byte on the TTL serial output (TX)."),
];

// Keywords: they shape the program instead of becoming one opcode each.
export const KEYWORD_HELP = [
  { name: "BEGIN … REPEAT", in: [], text: "A loop: REPEAT jumps back to BEGIN." },
  { name: "WHILE", in: ["condition"], text: "Inside BEGIN … REPEAT: leaves the loop (jumps past REPEAT) if condition is 0." },
  { name: "IF … ENDIF", in: ["condition"], text: "Runs the block only if condition is nonzero." },
  { name: "IF … ELSE … ENDIF", in: ["condition"], text: "Runs the first block if condition is nonzero, otherwise the second." },
  { name: "GOTO label", in: [], text: "Jumps to label, defined by writing label: anywhere." },
  { name: "SUB name", in: [], text: "Starts a subroutine. Writing name calls it; RETURN comes back. The first 128 can also be started over USB or serial." },
  { name: "123, -5, 0x1F", in: [], text: "A number pushes itself: decimal −32768 to 32767, or hex 0x0 to 0xFFFE. Numbers next to each other share one instruction." },
  { name: "# comment", in: [], text: "Everything after # on a line is ignored." },
];

// "a b → result" for a command.
export const stackEffect = (cmd) => `${cmd.in.join(" ") || "–"} → ${cmd.out?.join(" ") || "–"}`;
