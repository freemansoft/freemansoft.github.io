// The page: connecting, the tabs, one shared status poll, and saving. Each panel draws one
// part of a tab:
//   Status     controls-panel.js   servo sliders and output buttons
//              status-panel.js     live status (the log is in index.html)
//   Sequences  sequences-panel.js  sequences, played from this page
//   Script     scripts-panel.js    the script editor, upload, run and live script state
//   Settings   device-panel.js     the Maestro's identity and device settings, with Save
//              file-panel.js       settings file export and import
//              channels-panel.js   stored channel settings, with Save
// A panel has render(ctx) → HTML, wire(ctx), and optionally update(ctx) after each poll,
// where ctx is {maestro, settings, vars, save}.

import { webUsbProblem, chooseMaestro, watchUnplug } from "./connection.js";
import { $, esc, log, report } from "./ui.js";
import * as devicePanel from "./device-panel.js";
import * as filePanel from "./file-panel.js";
import * as channelsPanel from "./channels-panel.js";
import * as controlsPanel from "./controls-panel.js";
import * as statusPanel from "./status-panel.js";
import * as sequencesPanel from "./sequences-panel.js";
import * as scriptsPanel from "./scripts-panel.js";
import { setupTabs } from "./tabs.js";
import { showBuild } from "./build-info.js";

// Each tab's panels, in the order they're drawn.
const TABS = {
  status: [controlsPanel, statusPanel],
  sequences: [sequencesPanel],
  script: [scriptsPanel],
  settings: [devicePanel, filePanel, channelsPanel],
};
const PANELS = Object.values(TABS).flat();
const PANEL_BOXES = Object.keys(TABS).map(tab => `out-${tab}`);
const POLL_MS = 250;

let session = null;   // {maestro, settings, stopWatching} while connected

// ---- Drawing ----

const context = (vars) => ({ maestro: session.maestro, settings: session.settings, vars, save });

// Read everything from the board, then draw and wire all panels. Reading comes first, so a
// failed read never leaves half-wired controls. drafts: unsaved row edits to put back.
async function refresh(drafts = new Map()) {
  const s = session;
  if (!s.maestro.model.supported) {
    showPlaceholders(`${esc(s.maestro.model.name)} is not decoded yet.`);
    $("out-status").innerHTML = `<h2>${esc(s.maestro.model.name)}</h2><p>Serial number <b>${esc(s.maestro.serialNumber)}</b></p>` +
      `<p class="bad">${esc(s.maestro.model.name)} is not decoded yet; only the Micro Maestro 6 is.</p>`;
    return;
  }
  s.settings = await s.maestro.readSettings();
  const vars = await s.maestro.getVariables();
  if (session !== s) return;          // disconnected while reading
  const ctx = context(vars);
  for (const [tab, panels] of Object.entries(TABS)) $(`out-${tab}`).innerHTML = panels.map(p => p.render(ctx)).join("");
  for (const p of PANELS) p.wire(ctx);
  channelsPanel.restore(drafts);
  startPolling();
}

// If reading the board fails, say so and offer to try again rather than leave a dead page.
async function refreshOrOfferRetry(drafts) {
  try {
    await refresh(drafts);
  } catch (e) {
    report(`reading the Maestro failed: ${e.message ?? e}`, { error: true });
    showPlaceholders("Couldn't read the Maestro's settings; see the Status tab.");
    $("out-status").innerHTML = '<p class="bad">Couldn\'t read the Maestro\'s settings. ' +
      '<button id="retry">Try again</button></p>';
    $("retry").onclick = () => refreshOrOfferRetry();
  }
}

// ---- Saving ----

// Run a save, then redraw from the board, keeping unsaved edits in the other channel rows
// unless keepEdits is false (a settings file replaces every row). The page, including
// Disconnect, is locked while it runs. A playing sequence is stopped first: saving
// reinitializes the Maestro, which turns every servo off.
async function save(describe, ch, operation, { keepEdits = true } = {}) {
  const s = session;
  sequencesPanel.stopPlayback();
  stopPolling();
  const drafts = keepEdits ? channelsPanel.snapshot(ch) : new Map();
  setLocked(true);
  try {
    await operation();
    report(describe, { ok: true });
  } catch (e) {
    report(`save failed: ${e.message ?? e}`, { error: true });
  }
  if (session === s) await refreshOrOfferRetry(drafts);
  setLocked(false);
}

function setLocked(locked) {
  const controls = PANEL_BOXES.map(id => `#${id} button, #${id} input, #${id} select`).join(", ");
  document.querySelectorAll(controls).forEach(el => { if (locked) el.disabled = true; });
  $("disconnect").disabled = locked || !session;
}

// ---- Polling ----

// One poll for all panels: each GET_VARIABLES result goes to every panel's update().
let polling = false, pollTimer = null;

function startPolling() {
  if (polling) return;
  polling = true;
  schedulePoll();
}

function stopPolling() {
  polling = false;
  clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll() {
  pollTimer = setTimeout(async () => {
    const s = session;
    if (!polling || !s) return;
    try {
      const vars = await s.maestro.getVariables();
      if (!polling || session !== s) return;
      const ctx = context(vars);
      for (const p of PANELS) p.update?.(ctx);
    } catch (e) {
      report(`reading status failed: ${e.message ?? e}`, { error: true });
      stopPolling();
      return;
    }
    schedulePoll();
  }, POLL_MS);
}

// ---- Connecting ----

// Close the device and reset the page. Safe to call more than once.
// unplugged: the device is already gone, so closing it can only fail; that isn't logged.
async function teardown(reason, { unplugged = false } = {}) {
  const s = session;
  sequencesPanel.stopPlayback();
  stopPolling();
  session = null;
  if (s) {
    s.stopWatching();
    try {
      await s.maestro.close();
    } catch (e) {
      if (!unplugged) log(`closing failed: ${e.message ?? e}`);
    }
  }
  showPlaceholders();
  $("device-id").textContent = "";
  $("connect").disabled = false;
  $("disconnect").disabled = true;
  report(reason || "Not connected");
}

// What each tab shows while there's nothing to draw.
function showPlaceholders(why = "Not connected. Click <b>Connect to Maestro</b> above.") {
  for (const id of PANEL_BOXES) $(id).innerHTML = `<p class="note">${why}</p>`;
}

setupTabs($("tabs"));
showPlaceholders();
showBuild($("build"));
const problem = webUsbProblem();
$("support").innerHTML = problem ? `<span class="bad">${esc(problem)}</span>` : "WebUSB is available in this browser.";
$("connect").disabled = !!problem;

$("connect").onclick = async () => {
  $("connect").disabled = true;       // one connect at a time
  let maestro;
  try {
    maestro = await chooseMaestro(log);
  } catch (e) {
    report(`connect failed: ${e.message ?? e}`, { error: true });
    $("connect").disabled = false;
    return;
  }
  session = { maestro, settings: null, stopWatching: watchUnplug(maestro, () => teardown(
    "The Maestro was unplugged or reset. A running script whose servos draw too much power (a servo " +
    "powered from USB, say) can reset it. The log is on the Status tab.", { unplugged: true })) };
  $("disconnect").disabled = false;
  $("device-id").textContent = `${maestro.model.name} · serial ${maestro.serialNumber} · firmware ${maestro.firmware}`;
  report(`connected to ${maestro.model.name}, serial ${maestro.serialNumber}`, { ok: true });
  await refreshOrOfferRetry();
};

// Disconnecting leaves each servo at its last target, as Pololu's Control Center does.
// Use "All off" first to stop the pulses.
$("disconnect").onclick = () => teardown("Disconnected");
