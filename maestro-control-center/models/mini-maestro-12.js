// Pololu Mini Maestro 12-Channel USB Servo Controller (SDK values; not tried on hardware).
import { miniMaestro } from "./mini-maestro.js";

export default miniMaestro({ productId: 0x008a, name: "Mini Maestro 12", channels: 12, pwmChannel: 8 });
