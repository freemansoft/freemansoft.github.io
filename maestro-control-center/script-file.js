// Opening and saving script files for the Script tab: plain text, Pololu's .txt convention.
//
// Chrome and Edge (which the page needs for WebUSB anyway) have the File System Access API:
// the Save dialog picks a folder and name once, and later saves write back to the same file.
// Without it, Save downloads the file, and Open uses the ordinary file picker. A file dropped on
// the editor gives a handle to write back to when the browser offers one.
//
// The file currently open is kept here, not in the browser's storage: a reload forgets it,
// and the next Save asks again. openFile and openDropped only read a file; adopt() makes it the
// open file, once the editor has really been replaced with it. The Script tab calls forgetFile()
// when the editor gets a script from elsewhere (another Maestro, a settings file, the example).

import { download } from "./ui.js";

const TYPES = [{ description: "Maestro script", accept: { "text/plain": [".txt"] } }];
const MAX_BYTES = 256 * 1024;   // far more than any Maestro script; guards against dropping a big binary

let handle = null;              // FileSystemFileHandle to save back to, if any
let name = "";                  // the file's name, or "" when the script isn't from or in a file
let savedText = null;           // the text as last opened or saved, to tell unsaved changes

export const fileName = () => name;
export const canSaveInPlace = () => !!handle;
// Whether text differs from what was last opened or saved (or was never saved, and isn't empty).
export const hasUnsavedChanges = (text) => (savedText === null ? text.trim() !== "" : text !== savedText);

async function readFile(file) {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is ${file.size} bytes; a script file should be text, well under ${MAX_BYTES}`);
  const text = await file.text();
  if (text.includes("\u0000")) throw new Error(`${file.name} doesn't look like a text file`);
  return text;
}

// Make a file read by openFile or openDropped ({text, name, handle}) the open file: Save writes
// back to it (when there's a handle) and changes are measured against its text.
export function adopt({ text, name: fileName, handle: fileHandle }) {
  handle = fileHandle;
  name = fileName;
  savedText = text;
}

// Ask for a file and read it. Resolves to {text, name, handle}, or null if the user cancelled.
// The open file doesn't change until adopt().
export async function openFile() {
  if (window.showOpenFilePicker) {
    let picked;
    try {
      [picked] = await window.showOpenFilePicker({ types: TYPES, multiple: false });
    } catch (e) {
      if (e.name === "AbortError") return null;
      throw e;
    }
    const file = await picked.getFile();
    return { text: await readFile(file), name: file.name, handle: picked };
  }
  const file = await new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".txt,text/plain" });
    input.onchange = () => resolve(input.files[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  return file ? { text: await readFile(file), name: file.name, handle: null } : null;
}

// Read a file dropped on the page. Resolves to {text, name, handle}, or null if nothing usable was
// dropped. The open file doesn't change until adopt().
export async function openDropped(dataTransfer) {
  const item = [...dataTransfer.items].find((i) => i.kind === "file");
  if (!item) return null;
  // Ask for a handle (Chrome, Edge) before anything awaits: the drop's data goes away after.
  const handlePromise = item.getAsFileSystemHandle?.() ?? Promise.resolve(null);
  const file = item.getAsFile();
  const dropped = await handlePromise.catch(() => null);
  return { text: await readFile(file), name: file.name, handle: dropped?.kind === "file" ? dropped : null };
}

// Save text. Without saveAs, writes back to the open file if there is a handle; otherwise asks
// where (or downloads). Resolves to a description of what happened, or null if cancelled.
export async function saveFile(text, { saveAs = false } = {}) {
  if (handle && !saveAs) {
    if ((await handle.queryPermission?.({ mode: "readwrite" })) !== "granted" &&
        (await handle.requestPermission?.({ mode: "readwrite" })) !== "granted")
      throw new Error(`no permission to write ${name}`);
    await write(handle, text);
    savedText = text;
    return `saved to ${name}`;
  }
  const suggested = name || "maestro-script.txt";
  if (window.showSaveFilePicker) {
    let picked;
    try {
      picked = await window.showSaveFilePicker({ suggestedName: suggested, types: TYPES });
    } catch (e) {
      if (e.name === "AbortError") return null;
      throw e;
    }
    await write(picked, text);
    adopt({ text, name: picked.name, handle: picked });
    return `saved to ${picked.name}`;
  }
  download(text, suggested, "text/plain");
  adopt({ text, name: suggested, handle: null });
  return `downloaded as ${suggested}`;
}

async function write(fileHandle, text) {
  const out = await fileHandle.createWritable();
  await out.write(text);
  await out.close();
}

// Forget the open file (when the editor is filled with something else).
export function forgetFile() {
  handle = null;
  name = "";
  savedText = null;
}
