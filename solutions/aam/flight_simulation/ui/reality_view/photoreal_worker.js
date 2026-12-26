// The 실사화 pictures' own thread (photoreal_layer.js): each flight picture, as drawn, is scaled to the size the
// student takes, encoded as a JPEG, sent to the server's photoreal student and its photograph decoded here. On the
// page's thread the browser encodes a JPEG only in the gaps between frames, which kept a 320 x 512 picture some 35 ms
// in the encoder while the flight was being drawn.
import {sendPicture} from './photoreal_layer.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
// The requests below are answered for the window that opened them.
joinWorkspace();

const encoders = [];

self.onmessage = async ({data: {sequence, picture, width, height}}) => {
  const encoder = encoders.pop() ?? new OffscreenCanvas(width, height);
  try {
    const answer = await sendPicture(picture, {encoder, width, height, fetcher: (...request) => fetch(...request)});
    self.postMessage({sequence, ...answer}, answer.painted ? [answer.painted] : []);
  } catch (error) {
    self.postMessage({sequence, error: String(error?.message ?? error)});
  } finally {
    encoders.push(encoder);
  }
};
