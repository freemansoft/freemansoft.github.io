// The Channels table: each channel's stored mode and settings, with one Save per row.
// A row's servo boxes are enabled only while its Mode drop-down says Servo (or Servo Multiplied).

import {
  SERVO_FIELDS, HOME_POSITION, MODE_SETTINGS, HOME_OFF, HOME_IGNORE, OUTPUT_HIGH_TARGET,
  isOutputHigh, isServoMode, snapField, encodeServoSettings,
} from "./maestro.js";
import { $, esc, table, log, report } from "./ui.js";
import { loadExtras } from "./extras.js";

// ---- Home choices ----

// The Home drop-down's choices depend on the mode. On an Output, home off (target 0) and a
// go-to of 6000 or more are shown as low and high: which level is "off" depends on the wiring.
const HOME_OPTIONS = {
  Servo: [["off", "off"], ["ignore", "ignore"], ["goto", "go to"]],
  Output: [["off", "low (0)"], ["ignore", "no change"], ["high", "high (1)"]],
  Input: [["ignore", "ignore"]],
};
const homeOptions = (mode) => HOME_OPTIONS[mode] ?? HOME_OPTIONS.Servo;
const homeOptionsHtml = (mode, choice) => homeOptions(mode).map(([v, t]) =>
  `<option value="${v}"${v === choice ? " selected" : ""}>${t}</option>`).join("");

// The choice that shows a stored home.
const homeChoice = (home, mode) =>
  mode === "Input" ? "ignore"
  : mode === "Output" ? (home === HOME_IGNORE ? "ignore" : isOutputHigh(home) ? "high" : "off")
  : home === HOME_OFF ? "off" : home === HOME_IGNORE ? "ignore" : "goto";
const outputHome = (choice) => choice === "ignore" ? HOME_IGNORE : choice === "high" ? OUTPUT_HIGH_TARGET : HOME_OFF;
const outputHomeLabel = (choice) => HOME_OPTIONS.Output.find(([v]) => v === choice)[1];

// ---- What a row shows ----

// A channel's stored values as the row shows them: {hm, hpos, min, max, …} in display units.
function rowValues(mode, stored) {
  const values = Object.fromEntries(SERVO_FIELDS.map(f => [f.key, f.decode(stored[f.key])]));
  values.hm = homeChoice(stored.home, mode);
  values.hpos = HOME_POSITION.decode(stored.home > HOME_IGNORE ? stored.home : stored.neutral);
  return values;
}
const describeServo = (raw) => {
  const v = rowValues("Servo", raw);
  return `home ${v.hm === "goto" ? "go to " + v.hpos + " µs" : v.hm}, ` +
    SERVO_FIELDS.map(f => `${f.label.toLowerCase()} ${v[f.key]}${f.unit ? " " + f.unit : ""}`).join(", ");
};

const numberBox = (ch, f, value, label) =>
  `<input type="number" id="${f.key}${ch}" min="${f.lo}" max="${f.hi}" step="${f.step}" value="${value}" ` +
  `aria-label="Channel ${ch} ${label}">`;

export function render({ maestro, settings }) {
  const names = loadExtras(maestro.serialNumber).names ?? [];   // from an imported settings file
  const rows = settings.channels.map((c) => {
    const v = rowValues(c.mode, c), ch = c.ch;
    return [ch + (names[ch] ? ` <span class="channel-name">${esc(names[ch])}</span>` : ""),
      `<select id="mode${ch}" aria-label="Channel ${ch} mode">` + maestro.model.modes.map(m =>
        `<option${m === c.mode ? " selected" : ""}>${m}</option>`).join("") + "</select>",
      `<select id="hm${ch}" aria-label="Channel ${ch} home">${homeOptionsHtml(c.mode, v.hm)}</select> ` +
        numberBox(ch, { ...HOME_POSITION, key: "hpos" }, v.hpos, "home position (µs)"),
      ...SERVO_FIELDS.map(f => numberBox(ch, f, v[f.key], f.label.toLowerCase() + (f.unit ? ` (${f.unit})` : ""))),
      `<button id="save${ch}">Save</button> <button id="factory${ch}">Factory values</button>`];
  });
  return "<h3>Channels (stored settings)</h3>" + $("channel-help").innerHTML +
    table(["Ch", "Mode", "Home", ...SERVO_FIELDS.map(f => f.label + (f.unit ? ` (${f.unit})` : "")), ""], rows);
}

// ---- Wiring ----

const rows = new Map();   // ch → {snapshot(), restore(draft)}

// save(describe, operation): runs a save and redraws the page (app.js).
export function wire({ maestro, settings, save }) {
  rows.clear();
  for (const c of settings.channels) {
    const ch = c.ch, stored = rowValues(c.mode, c);
    const sel = $(`mode${ch}`), hm = $(`hm${ch}`), hpos = $(`hpos${ch}`), factory = $(`factory${ch}`);
    const boxes = Object.fromEntries(SERVO_FIELDS.map(f => [f.key, $(`${f.key}${ch}`)]));
    const setValues = (v) => {
      hm.value = v.hm; hpos.value = v.hpos;
      for (const f of SERVO_FIELDS) boxes[f.key].value = v[f.key];
    };

    // Enable what the selected mode can change. Only servos have a go-to position.
    const sync = () => {
      const servo = isServoMode(sel.value);
      for (const b of Object.values(boxes)) b.disabled = !servo;
      hm.disabled = sel.value === "Input";
      hpos.disabled = !servo || hm.value !== "goto";
      hpos.style.visibility = servo ? "" : "hidden";
      factory.disabled = !servo;
    };
    // A new mode shows what saving it will store: factory values for Servo, the mode's fixed
    // values otherwise. Going back to the stored mode shows the stored values again.
    const showMode = (mode) => {
      hm.innerHTML = homeOptionsHtml(mode, "");
      setValues(mode === c.mode ? stored : rowValues(mode, MODE_SETTINGS[mode]));
      sync();
    };
    sel.onchange = () => showMode(sel.value);
    hm.onchange = sync;
    sync();

    // Keep each box inside what the Maestro can store: clamp to its range and snap to the
    // value that would actually be saved. An empty or non-number entry goes back to the old value.
    for (const [box, f] of [...SERVO_FIELDS.map(f => [boxes[f.key], f]), [hpos, HOME_POSITION]]) {
      box.onfocus = () => { box.dataset.prev = box.value; };
      box.onchange = () => {
        const v = box.value === "" ? NaN : +box.value;
        const n = Number.isFinite(v) ? snapField(f, v) : +box.dataset.prev;
        if (String(n) !== box.value) log(`channel ${ch} ${f.label.toLowerCase()}: ${box.value || "(empty)"} → ${n}`);
        box.value = n;
      };
    }
    factory.onclick = () => { setValues(rowValues("Servo", MODE_SETTINGS.Servo)); sync(); };

    $(`save${ch}`).onclick = () => {
      const want = sel.value;
      if (want === "Output") {
        if (want !== c.mode)
          return save(`channel ${ch} is now Output, home ${outputHomeLabel(hm.value)}`, ch,
            () => maestro.saveMode(ch, "Output", { home: outputHome(hm.value) }));
        if (hm.value !== stored.hm)
          return save(`channel ${ch} saved: home ${outputHomeLabel(hm.value)}`, ch,
            () => maestro.saveHome(ch, outputHome(hm.value)));
        return report(`channel ${ch}: nothing changed to save`);
      }
      if (!isServoMode(want)) {
        if (want !== c.mode) return save(`channel ${ch} is now ${want}`, ch, () => maestro.saveMode(ch, want));
        return report(`channel ${ch}: nothing changed to save`);
      }
      let raw;
      try {
        const values = Object.fromEntries(SERVO_FIELDS.map(f => [f.key, +boxes[f.key].value]));
        const home = hm.value === "off" ? HOME_OFF : hm.value === "ignore" ? HOME_IGNORE
          : hpos.value === "" ? NaN : HOME_POSITION.encode(+hpos.value);
        raw = encodeServoSettings(values, home);
      } catch (e) {
        return report(`channel ${ch} not saved: ${e.message}`, { error: true });
      }
      return want !== c.mode
        ? save(`channel ${ch} is now ${want}: ${describeServo(raw)}`, ch, () => maestro.saveMode(ch, want, raw))
        : save(`channel ${ch} saved: ${describeServo(raw)}`, ch, () => maestro.saveChannelSettings(ch, raw));
    };

    const snap = () => ({ mode: sel.value, hm: hm.value, hpos: hpos.value,
      ...Object.fromEntries(SERVO_FIELDS.map(f => [f.key, boxes[f.key].value])) });
    const asDrawn = JSON.stringify(snap());
    rows.set(ch, {
      snapshot: snap,
      edited: () => JSON.stringify(snap()) !== asDrawn,
      restore: (draft) => {
        if (draft.mode !== sel.value && [...sel.options].some(o => o.value === draft.mode)) {
          sel.value = draft.mode;
          showMode(draft.mode);
        }
        if ([...hm.options].some(o => o.value === draft.hm)) hm.value = draft.hm;
        hpos.value = draft.hpos;
        for (const f of SERVO_FIELDS) boxes[f.key].value = draft[f.key];
        sync();
      },
    });
  }
}

// Unsaved edits in rows other than the one being saved, so a redraw keeps them. Rows that
// weren't edited aren't kept: the redraw shows what the Maestro now stores.
export function snapshot(exceptCh) {
  return new Map([...rows].filter(([ch, r]) => ch !== exceptCh && r.edited()).map(([ch, r]) => [ch, r.snapshot()]));
}
export function restore(drafts) {
  for (const [ch, draft] of drafts) rows.get(ch)?.restore(draft);
}
