# Sample scripts

Maestro scripts for trying the Script tab: open one with **Open file…** (or drop it on the
editor), then upload it with the upload button and start it with ▶. They're written for the Micro Maestro 6 test board in
the main README: servos on channels 0 and 1, a potentiometer on channel 4 (Input), and a
wire from channel 5 (Output) to channel 3 (Input). Each file says what it needs. They use
only commands every Maestro has, so they run on a Mini too, with the channels changed to
match its wiring.

Scripts for the Mini Maestros (12, 18 and 24) are in [mini/](mini/README.md): PWM, PEEK and
POKE, SERIAL_SEND_BYTE, and the digital-only inputs.

Pololu's compiler gives the same bytes for every one of them (they're in
`tools/bytecode-reference/golden.json`), and `tests/samples.test.mjs` checks the sizes below.

| File | Size | What it shows |
|---|---|---|
| `01-blink-led.txt` | 12 bytes | The red LED; no servos needed. |
| `02a-sweep-written-out.txt` | 58 bytes | Servo 0 through five positions, every step written out (11 bytes a step). |
| `02b-sweep-subroutine.txt` | 31 bytes | The same, with the repeated part in a subroutine (4 bytes a step). |
| `02c-sweep-small-numbers.txt` | 29 bytes | Positions as 0–255 numbers, multiplied back (3 bytes a step). |
| `02d-sweep-one-line.txt` | 26 bytes | All positions pushed at once: one instruction for five numbers. |
| `02e-sweep-table.txt` | 39 bytes | A table of 16 positions played by a DEPTH loop: one byte per position. |
| `03a-pot-follow.txt` | 16 bytes | The pot on channel 4 steers servo 0, as fast as the loop runs. With the servo powered from USB this can reset the Maestro; use 03d. |
| `03b-pot-three-positions.txt` | 41 bytes | The pot picks one of three positions (IF … ELSE … ENDIF). |
| `03c-pot-both-servos.txt` | 28 bytes | The pot moves both servos in opposite directions (no delay either: same caution as 03a). |
| `03d-pot-follow-gently.txt` | 52 bytes | 03a made safe for a servo on USB power: a speed limit, a deadband, and a 20 ms delay per reading. |
| `04-output-loopback.txt` | 53 bytes | Drives channel 5, reads it back on channel 3, and blinks the LED if the wire works. |
| `05-smooth-moves.txt` | 37 bytes | Speed and acceleration limits, waiting with GET_MOVING_STATE. |
| `06-start-at-subroutine.txt` | 83 bytes | Subroutines to start with ▶ and "Start from", two of them with a number. |
| `07-call-depth-warning.txt` | 25 bytes | Recursion: compiles, with a call-stack warning. |
| `08-compile-error.txt` | error | A deliberate mistake, to see how errors are shown (line 5). |
| `09-red-led-from-usb.txt` | 25 bytes | The red LED switched from the computer: subroutines started with "Start from" (red_on, red_off, blink with a count). No wiring; any Maestro. Tried on the Mini 18: red_on lit the LED and left it on, blink with 3 blinked three times and stopped, red_off turned it off. |

The `02` files are one program made smaller step by step, after the same idea in section 6.c
of Pololu's user's guide: 58, 31, 29, 26 bytes. The Micro Maestro holds 1024.

Pololu's own example scripts from 6.c are in `tools/bytecode-reference/pololu-examples.txt`.

**Servos powered from USB.** A loop with no `delay` updates a servo thousands of times a second,
and an analog reading always jitters a little, so the servo keeps working and drawing current.
Powered from USB, that can sag the supply until the Maestro resets: it drops off USB and the
page goes back to Connect. Every servo plugged in adds load, even one the script isn't moving:
on the test board, 03a reset the Maestro with two servos on USB power but ran with one. Slow the loop with `20 delay` (milliseconds) inside it, add a speed
limit or a deadband (03d does all three), or better, give the servos their own supply. If the
script is set to run at startup, untick that first, or the board resets again on every power-up.
