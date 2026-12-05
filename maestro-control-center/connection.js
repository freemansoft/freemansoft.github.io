// Finding and opening a Maestro over WebUSB. The page's Connect and Disconnect buttons are in app.js.

import { VENDOR_ID, Maestro } from "./maestro.js";

// Why this browser can't use WebUSB, or null if it can.
export function webUsbProblem() {
  if (!window.isSecureContext) return "This page is not in a secure context (use https or localhost).";
  if (!("usb" in navigator)) return "This browser has no WebUSB (navigator.usb). Use Chrome or Edge.";
  return null;
}

// Show the browser's device picker, limited to Pololu devices, and open the one chosen.
export async function chooseMaestro(log) {
  const device = await navigator.usb.requestDevice({ filters: [{ vendorId: VENDOR_ID }] });
  return openMaestro(device, log);
}

// Open a USBDevice the user has already allowed, wrap it in a Maestro and check it answers.
// If that check fails, the device is closed again before the error is thrown.
export async function openMaestro(device, log) {
  await device.open();
  try {
    if (device.configuration === null) await device.selectConfiguration(1);
    log(`opened ${device.productName} (0x${device.productId.toString(16)}), serial ${device.serialNumber}`);
    log("interfaces: " + device.configuration.interfaces.map(i =>
      `${i.interfaceNumber}: class 0x${i.alternate.interfaceClass.toString(16)}${i.claimed ? " (claimed)" : ""}`).join(", "));
    const maestro = new Maestro(device, { log });
    maestro.initialized = await maestro.connect();
    return maestro;
  } catch (e) {
    await device.close().catch(() => {});
    throw e;
  }
}

// Call onUnplug once if this Maestro is unplugged. Returns a function that stops watching.
export function watchUnplug(maestro, onUnplug) {
  const listener = (event) => { if (event.device === maestro.device) onUnplug(); };
  navigator.usb.addEventListener("disconnect", listener);
  return () => navigator.usb.removeEventListener("disconnect", listener);
}
