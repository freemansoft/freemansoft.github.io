// Small helpers shared by the page's panels.

import { USER_GUIDE, isDetectBaud } from "./maestro.js";

export const $ = (id) => document.getElementById(id);

// Escape text from the device (or anywhere not written in this code) before it goes in HTML.
export const esc = (text) => String(text).replace(/[&<>"']/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

// A number in upper-case hex, zero-padded: hex(0xdedc) is "DEDC", hex(5, 2) is "05".
export { hex } from "./maestro.js";

// A target or pulse width in quarter-µs, as µs.
export const us = (q) => (q / 4).toFixed(q % 4 ? 2 : 0) + " µs";

// A number box: <input type=number> with the range and step of f ({ lo, hi, step }).
export const numberBox = (id, f, value, label) =>
  `<input type="number" id="${id}" min="${f.lo}" max="${f.hi}" step="${f.step}" value="${value}" aria-label="${esc(label)}">`;

// Make a number box accept only what can be stored: an empty or non-number entry goes back to
// the value it had before; anything else becomes fit(v) (clamped and snapped), logged if that
// changed it ("what: typed → kept"). Then onSet(n) is called.
export function wireNumberBox(el, { fit, what, onSet = () => {} }) {
  let before = el.value;
  el.onfocus = () => { before = el.value; };
  el.onchange = () => {
    const v = el.value === "" ? NaN : +el.value;
    const n = Number.isFinite(v) ? fit(v) : +before;
    if (String(n) !== el.value) log(`${what}: ${el.value || "(empty)"} → ${n}`);
    el.value = before = n;
    onSet(n);
  };
}

// Append to the log on the Status tab.
export function log(msg) {
  const el = $("log");
  el.textContent += msg + "\n";
  el.scrollTop = el.scrollHeight;
}

// Show a result in the status strip below the title bar (and in the log), so it isn't missed:
// green for a success, red for an error, plain otherwise. The box flashes on each change.
export function report(msg, { error = false, ok = false } = {}) {
  log(msg);
  const el = $("status");
  $("status-text").textContent = msg;   // the bar also holds the build label
  el.classList.toggle("bad", error);
  el.classList.toggle("ok", ok && !error);
  el.classList.remove("flash");
  void el.offsetWidth;          // restart the flash animation
  el.classList.add("flash");
}

// The warning shown on the Status, Sequences and Settings tabs while the serial mode is
// "UART, detect baud rate" (see SERIAL_MODE_DETECT_BAUD in maestro.js), worded to read right on
// each of them.
export const DETECT_BAUD_WARNING = '<div class="callout"><b>No servo pulses until the baud rate is detected.</b> ' +
  'The serial mode is <b>UART, detect baud rate</b>, so the Maestro sends no servo pulses until it receives ' +
  "the byte 0xAA on its RX pin; meanwhile its yellow LED blinks slowly. Servo targets are still accepted and " +
  "shown, but servos won't move. Outputs work as usual. Unless something sends 0xAA to the Maestro, set " +
  "<b>Serial mode</b> to <b>USB Dual Port</b> under Device settings on the Settings tab and save " +
  `(<a href="${USER_GUIDE}#1.c" target="_blank" rel="noopener">user's guide 1.c</a>).</div>`;
// The warning if the stored serial mode needs it, else "".
export const detectBaudWarning = (settings) => isDetectBaud(settings.device.serialMode) ? DETECT_BAUD_WARNING : "";

// A handler that reports a failure in the status strip: failed("export")(e) shows
// "export failed: <message>". For a promise: .catch(failed("export")).
export const failed = (what) => (e) => report(`${what} failed: ${e.message ?? e}`, { error: true });

// Help text folded under a summary line, closed until clicked, so buttons get their own row
// instead of following a paragraph. html is HTML: escape anything not built here.
export const help = (summary, html) => `<details class="help"><summary>${summary}</summary>${html}</details>`;

// Hand the user a text file to save, as the browser's download.
export function download(text, filename, type = "application/xml") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// A table from header labels and rows of cells. Cells are HTML: escape anything not built here.
// It sits in a box that scrolls sideways when the table is wider than the window.
export function table(headers, rows, { id = "" } = {}) {
  return `<div class="table-wrap"><table${id ? ` id="${id}"` : ""}><tr>` + headers.map(h => `<th>${h}</th>`).join("") + "</tr>" +
    rows.map(r => "<tr>" + r.map(c => `<td>${c}</td>`).join("") + "</tr>").join("") + "</table></div>";
}
