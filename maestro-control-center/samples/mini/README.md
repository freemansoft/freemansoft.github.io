# Mini Maestro sample scripts

Scripts that need a Mini Maestro (12, 18 or 24): they use commands the Micro Maestro
doesn't have (`pwm`, `peek`, `poke`, `serial_send_byte`), or channels it doesn't have.
Open one on the Script tab with **Open file…**, upload it, and start it with ▶, as with the
[Micro samples](../README.md).

They're written for the Mini Maestro 18 test board in the main README's
[Test hardware](../../README.md#test-hardware) section:

- a potentiometer on channel 0 (Input);
- an LED with a resistor on channel 12 (Output), the PWM channel;
- a wire from channel 14 (Output) to channel 15 (Input);
- for `07` only, a wire from TX to RX, and serial mode "UART, fixed baud rate" (the
  board is otherwise in USB Dual Port, where RX bytes go to the PC instead).

Set the channel modes on the Settings tab first. A script can't change them. To add a button
or switch, see [wiring inputs](../../docs/wiring-inputs.md): it needs a pull-up resistor. A Mini 24
works the same. On a Mini 12 the PWM output is channel 8, and it has no channels above 11,
so `03` doesn't apply there. Each file says what it needs.

Only `05` has been through Pololu's compiler (it's in `tools/bytecode-reference/golden.json`,
from when it was a Micro-folder sample). The others are checked by the app's compiler alone,
which matches Pololu's on every script in `golden.json`; `tests/samples.test.mjs` checks the
sizes below.

| File | Size | What it shows |
|---|---|---|
| `01-pwm-fade.txt` | 49 bytes | The PWM output fades the LED on channel 12 up and down. |
| `02-pot-dims-led.txt` | 20 bytes | The pot on channel 0 sets the LED's brightness through PWM. |
| `03-digital-input.txt` | 43 bytes | Channel 15's digital-only input reads 0 or 1023: the LED copies it while channel 14 switches. |
| `04-peek-poke.txt` | 34 bytes | PEEK and POKE keep a counter at the bottom of the stack. |
| `05-serial-output.txt` | 28 bytes | SERIAL_SEND_BYTE sends Mini SSC commands out of TX. Not yet tried on a board. |
| `06-mailbox.txt` | 24 bytes | A mailbox: the script reads a number left in channel 2's target (move its slider on the Status tab) and makes it the LED's brightness. No wiring. |
| `07-serial-loopback.txt` | 95 bytes | The Maestro talks to itself: SERIAL_SEND_BYTE sends "set channel 2's target" out of TX, a wire brings it back to RX, and the LED fades with what arrives. Needs serial mode UART, fixed baud rate. |

Tried on the Mini 18 test board:

- `04`: its stack held only the counter as it ran (4 s, counting to 17).
- `06`: channel 2's slider on the Status tab dims and brightens the LED. A script read back
  exactly the target set on channel 2 (6000, 4000, 7996), held to the channel's min and
  max (9000 read 8000, 2000 read 3968), and 0 for off.
- `07`: with a wire from TX to RX and serial mode UART, fixed baud rate (9600), channel 2's
  target, read over USB as it ran, rose from 3968 to 8000 and back in steps of 64, as the
  script sent them, with no errors; the LED faded and the red LED stayed off. The first
  run of SERIAL_SEND_BYTE on a board.

Scripts like `01` and `02` (a blinking LED, and `pwm` dimming it) have run on it, but not
these files yet.
