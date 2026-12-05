// Pololu Mini Maestro 24-Channel USB Servo Controller (SDK values; not tried on hardware).
import { miniMaestro } from "./mini-maestro.js";

export default miniMaestro({
  productId: 0x008c,
  name: "Mini Maestro 24",
  channels: 24,
  // Only the 24-channel Mini has ENABLE_PULLUPS (parameter 21, 1 byte, 0 or 1).
  extraParameters: { ENABLE_PULLUPS: 21 },
});
