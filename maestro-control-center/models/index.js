// Every Maestro model, by USB product ID. Each model's details are in its own file.
import microMaestro6 from "./micro-maestro-6.js";
import miniMaestro12 from "./mini-maestro-12.js";
import miniMaestro18 from "./mini-maestro-18.js";
import miniMaestro24 from "./mini-maestro-24.js";

const MODELS = [microMaestro6, miniMaestro12, miniMaestro18, miniMaestro24];

// The model with this product ID, or for an unknown product, just a name to show.
export function modelFor(productId) {
  return MODELS.find(m => m.productId === productId) ?? { name: `unknown product 0x${productId.toString(16)}` };
}

// Whether a model from modelFor is one this app knows (and so can read and write).
export const isKnownModel = (model) => MODELS.includes(model);
