// Export and import of Pololu Maestro Control Center settings files.
// Importing shows what would change and writes nothing until you click Apply.

import { parseSettingsFile, serializeSettingsFile, settingsFromMaestro, settingsToMaestro } from "./settings-file.js";
import { SERIAL_MODES } from "./maestro.js";
import { loadExtras, saveExtras } from "./extras.js";
import { $, esc, table, report, download, help, failed } from "./ui.js";

export function render() {
  return "<h3>Settings file</h3>" +
    help("About settings files", '<p class="note">These are Pololu Maestro Control Center settings files (XML). ' +
      "<b>Export</b> saves the Maestro's settings. <b>Import</b> shows every setting the file would change " +
      "and writes nothing until you click <b>Apply to Maestro</b>.</p>" +
      "<p class=\"note\">The Maestro doesn't store channel names, sequences or the script's source, so this " +
      "browser keeps them: an export includes the sequences on the Sequences tab, and the names and script " +
      "from the last import (or the Script tab). Importing never uploads or starts a script.</p>") +
    '<p class="button-row"><button id="file-export" title="Save the Maestro\'s settings as a Control Center settings file">' +
    'Export settings file</button> ' +
    '<label class="file-pick">Import settings file <input type="file" id="file-import" accept=".txt,.xml,text/xml,text/plain"></label></p>' +
    '<div id="file-preview"></div>';
}

// The model's pull-up setting (only the Mini 24 has one), or undefined.
const pullupSetting = (model) => model.deviceParams.find((p) => p.key === "enablePullups");

// The settings that differ between two files' contents, as [setting, on the Maestro, in the file].
// Pull-ups are compared only on a model that has them (the Mini 24), a missing value read as off
// as applying the file does; on other models a file's pull-ups are ignored.
function differences(a, b, model) {
  const rows = [];
  const pullups = pullupSetting(model);
  const device = [
    ["Serial mode", (s) => SERIAL_MODES[s.serialMode]], ["Fixed baud rate", (s) => s.fixedBaudRate],
    ["Serial timeout (10 ms)", (s) => s.serialTimeout], ["Serial CRC", (s) => s.enableCrc],
    ["Never sleep", (s) => s.neverSuspend], ["Serial device number", (s) => s.serialDeviceNumber],
    ["Mini SSC offset", (s) => s.miniSscOffset],
    ...(pullups ? [[pullups.label, (s) => !!s.enablePullups]] : []),
    ...Object.keys({ ...a.timing, ...b.timing }).map(k => [k, (s) => s.timing[k]]),
  ];
  for (const [label, get] of device) if (get(a) !== get(b)) rows.push([label, get(a), get(b)]);
  const keys = ["name", "mode", "homeMode", "home", "min", "max", "neutral", "range", "speed", "acceleration"];
  b.channels.forEach((cb, ch) => {
    const ca = a.channels[ch] ?? {};
    for (const k of keys) if (ca[k] !== cb[k]) rows.push([`Channel ${ch} ${k}`, ca[k] ?? "", cb[k] ?? ""]);
  });
  return rows;
}

export function wire({ maestro, save }) {
  $("file-export").onclick = async () => {
    try {
      const stored = await maestro.readSettings();
      const extras = loadExtras(maestro.serialNumber);
      const text = serializeSettingsFile(settingsFromMaestro(stored, extras),
        { periodMs: maestro.model.timing.periodMs(stored.device.timing) });
      download(text, `maestro_${maestro.serialNumber}_settings.xml`);
      report(extras.script === undefined
        ? "Settings file exported. It has no script, because the Maestro can't give its script back; " +
          "applying this file in Control Center could replace the Maestro's script with an empty one."
        : "Settings file exported, with the names and sequences, and the script from the Script tab.", { ok: true });
    } catch (e) {
      failed("export")(e);
    }
  };

  $("file-import").onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = "";   // so choosing the same file again still fires
    if (!file) return;
    const preview = $("file-preview");
    let parsed, plan, current;
    try {
      parsed = parseSettingsFile(await file.text());
      plan = settingsToMaestro(parsed.settings, maestro.model);
      current = settingsFromMaestro(await maestro.readSettings(), loadExtras(maestro.serialNumber));
    } catch (e) {
      preview.innerHTML = "";
      return report(`${file.name}: ${e.message ?? e}`, { error: true });
    }
    const s = parsed.settings;
    const list = (title, items, cls = "") => items.length
      ? `<p class="${cls}"><b>${title}</b></p><ul class="${cls}">` + items.map(i => `<li>${esc(i)}</li>`).join("") + "</ul>" : "";
    const changes = differences(current, s, maestro.model);
    const ignored = [];
    const have = current.sequences.length;
    if (s.sequences.length || have)
      ignored.push(s.sequences.length
        ? `${s.sequences.length} sequence(s): they replace the ${have} on the Sequences tab.`
        : `The file has no sequences, so applying it removes the ${have} on the Sequences tab.`);
    if (s.enablePullups !== undefined && !pullupSetting(maestro.model))
      ignored.push(`EnablePullups=${s.enablePullups}: only the Mini Maestro 24 has pull-ups.`);
    if (s.script.trim()) ignored.push("A script: it replaces the one on the Script tab, but isn't uploaded; upload it from the Script tab.");
    if (s.scriptDone !== current.scriptDone)
      ignored.push(`ScriptDone=${s.scriptDone}: not applied, so applying this file never starts or stops a script.`);

    preview.innerHTML = `<div class="import-preview"><p><b>${esc(file.name)}</b></p>` +
      list("Can't apply this file:", plan.errors, "bad") +
      list("Warnings:", parsed.warnings) +
      list("Rounded to what the Maestro stores:", plan.notes) +
      list("Not applied to the Maestro:", ignored) +
      (changes.length
        ? `<p><b>${changes.length} change(s):</b></p>` +
          table(["Setting", "On the Maestro", "In the file"], changes.map(r => r.map(v => esc(v))))
        : "<p>No setting differs from the Maestro.</p>") +
      `<p><button id="file-apply"${plan.errors.length ? " disabled" : ""}>Apply to Maestro</button> ` +
      '<button id="file-cancel">Cancel</button></p></div>';
    report(plan.errors.length ? `${file.name} can't be applied; see the Settings file section.`
      : `${file.name} read: ${changes.length} change(s) to review before applying.`, { error: !!plan.errors.length });

    $("file-cancel").onclick = () => { preview.innerHTML = ""; report("Import cancelled."); };
    // The names, sequences and script are kept only once the settings are saved.
    $("file-apply").onclick = () => save(`${file.name} applied to the Maestro`, null, async () => {
      await maestro.saveAll(plan.device, plan.channels);
      // A file with no script leaves the Script tab's script as it is.
      const script = s.script.trim() ? s.script : loadExtras(maestro.serialNumber).script;
      saveExtras(maestro.serialNumber, { names: s.channels.map(c => c.name), sequences: s.sequences, script });
    }, { keepEdits: false });
  };
}
