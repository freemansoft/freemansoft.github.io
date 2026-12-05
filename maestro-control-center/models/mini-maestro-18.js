// Pololu Mini Maestro 18-Channel USB Servo Controller (SDK values; not tried on hardware).
import { miniMaestro } from "./mini-maestro.js";

export default miniMaestro({ productId: 0x008b, name: "Mini Maestro 18", channels: 18 });
