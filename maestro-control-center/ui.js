// Small helpers shared by the page's panels.

export const $ = (id) => document.getElementById(id);

// Escape text from the device (or anywhere not written in this code) before it goes in HTML.
export const esc = (text) => String(text).replace(/[&<>"']/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

// A number in upper-case hex, zero-padded: hex(0xdedc) is "DEDC", hex(5, 2) is "05".
export const hex = (n, digits = 4) => n.toString(16).toUpperCase().padStart(digits, "0");

// A target or pulse width in quarter-µs, as µs.
export const us = (q) => (q / 4).toFixed(q % 4 ? 2 : 0) + " µs";

// Append to the log at the bottom of the page.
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
