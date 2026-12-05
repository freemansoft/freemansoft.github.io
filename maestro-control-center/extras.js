// What a settings file holds that the Maestro doesn't store: channel names, sequences and the
// script's source. Kept in this browser per Maestro serial number, so exporting can write
// back what was last imported.

const key = (serial) => `maestro-extras:${serial}`;

export function loadExtras(serial) {
  try {
    return JSON.parse(localStorage.getItem(key(serial))) ?? {};
  } catch {
    return {};
  }
}

export function saveExtras(serial, extras) {
  localStorage.setItem(key(serial), JSON.stringify(extras));
}
