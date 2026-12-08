// Pololu Mini Maestro 18-Channel USB Servo Controller (tried on a board with firmware 1.02).
import { miniMaestro } from "./mini-maestro.js";

export default miniMaestro({ productId: 0x008b, name: "Mini Maestro 18", channels: 18, pwmChannel: 12, tested: true });
