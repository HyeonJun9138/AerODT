// GPS 끊김 시험's own thread (visual_fix_link.js): each down lens picture is encoded as a JPEG here, as the recorded
// flights kept the down lens (generative_view_page.js captureDownLens, quality 0.92), and sent with the aircraft's
// attitude and height to the server's visual position fix; its answer goes back to the page. On the page's thread the
// browser encodes a JPEG only in the gaps between frames (photoreal_worker.js).
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
// The requests below are answered for the window that opened them.
joinWorkspace();
const QUALITY = .92;
let encoder = null;

self.onmessage = async ({data: {id, picture, query, timeoutMs}}) => {
  try {
    if (!encoder || encoder.width !== picture.width || encoder.height !== picture.height)
      encoder = new OffscreenCanvas(picture.width, picture.height);
    encoder.getContext('2d', {alpha: false}).drawImage(picture, 0, 0);
    const jpeg = await encoder.convertToBlob({type: 'image/jpeg', quality: QUALITY});
    const response = await fetch('/api/v1/drone/urban/visual-fix?' + new URLSearchParams(query), {
      method: 'POST', body: jpeg, headers: {'Content-Type': 'image/jpeg'}, cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs)});
    if (!response.ok) {
      let detail = '';
      try {detail = (await response.json())?.detail ?? '';} catch {detail = '';}
      self.postMessage({id, status: response.status, detail: String(detail).slice(0, 200)});
      return;
    }
    self.postMessage({id, status: 200, result: await response.json(), bytes: jpeg.size});
  } catch (error) {
    self.postMessage({id, status: 0, detail: String(error?.name === 'TimeoutError' ? 'timeout' : error?.message ?? error)});
  } finally {
    picture.close?.();
  }
};
