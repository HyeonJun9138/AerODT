// One short-lived worker per new aircraft rig. The GLB and scratch grids
// never cross back into the renderer. Only the two final masks do.
import {maskFromGlb, SHADOW_MASK} from './drone_shadow.js';

self.onmessage = async ({data: {url, propellers, turns}}) => {
  try {
    const response = await fetch(url);
    if (!response.ok) return self.postMessage(null);
    const mask = maskFromGlb(await response.arrayBuffer(), {propellers, turns}, {...SHADOW_MASK, contacts:true});
    const buffers = mask ? [mask.pixels.buffer] : [];
    if (mask?.contact) buffers.push(mask.contact.pixels.buffer);
    self.postMessage(mask, buffers);
  } catch {
    self.postMessage(null);
  }
};
