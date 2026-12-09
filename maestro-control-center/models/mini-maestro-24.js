// Pololu Mini Maestro 24-Channel USB Servo Controller (SDK values; not tried on hardware).
import { miniMaestro } from "./mini-maestro.js";

export default miniMaestro({
  productId: 0x008c,
  name: "Mini Maestro 24",
  channels: 24,
  pwmChannel: 12,
  // Only the 24-channel Mini has ENABLE_PULLUPS (parameter 21, 1 byte, 0 or 1): the SDK reads
  // and writes it only when there are more than 18 channels. The key matches the settings file.
  deviceParams: [{ key: "enablePullups", id: 21, size: 1, lo: 0, hi: 1, label: "Enable pull-ups on channels 18-20" }],
});
