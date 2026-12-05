// Every Maestro model, by USB product ID. Each model's details are in its own file.
import microMaestro6 from "./micro-maestro-6.js";
import miniMaestro12 from "./mini-maestro-12.js";
import miniMaestro18 from "./mini-maestro-18.js";
import miniMaestro24 from "./mini-maestro-24.js";

const MODELS = [microMaestro6, miniMaestro12, miniMaestro18, miniMaestro24];

export function modelFor(productId) {
  return MODELS.find(m => m.productId === productId)
    ?? { name: `unknown product 0x${productId.toString(16)}`, supported: false };
}
