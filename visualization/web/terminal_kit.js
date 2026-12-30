// The parts the storey under a deck is put together from, read from one file.
//
// tools/visual_assets/build_terminal_kit.py writes the file and says what a corner is made of: its place (three
// floats), its normal and occlusion (four signed bytes), its colour and finish (four bytes), its place on a sign (two
// shorts). Nothing is interpreted here beyond that, because terminal_interior.js copies corners as they are.

export const TERMINAL_KIT_URL = '/visual-assets/procedural/terminal_kit/terminal_kit.glb?v=20261230_1';
export const CORNER_BYTES = 24;

/** The kit in a file's bytes: `modules` by name, each with a solid and a clear part, and the shared arrays. */
export function readTerminalKit(bytes) {
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw Error('Invalid terminal kit');
  const length = view.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)));
  const start = 28 + length, [corners, faces] = doc.bufferViews, found = doc.extras?.modules;
  if (!found || corners.byteStride !== CORNER_BYTES || start % 4) throw Error('Unknown terminal kit');
  const modules = new Map();
  for (const [name, {low, high, ...parts}] of Object.entries(found)) {
    const read = part => part && {first: part[0], count: part[1], faceFirst: part[2], faceCount: part[3]};
    modules.set(name, {low, high, solid: read(parts.solid), clear: read(parts.clear)});
  }
  return {modules,
    place: new Float32Array(bytes, start, corners.byteLength / 4),
    signed: new Int8Array(bytes, start, corners.byteLength),
    byte: new Uint8Array(bytes, start, corners.byteLength),
    short: new Uint16Array(bytes, start, corners.byteLength / 2),
    faces: new Uint16Array(bytes, start + faces.byteOffset, faces.byteLength / 2)};
}

let reading = null;
/** The kit, fetched once for the page. A failure is forgotten, so the next deck asks again. */
export function terminalKit(url = TERMINAL_KIT_URL, get = globalThis.fetch) {
  reading ??= Promise.resolve(get(url)).then(answer => {
    if (!answer.ok) throw Error('Terminal kit unavailable');
    return answer.arrayBuffer();
  }).then(readTerminalKit).catch(error => {reading = null; throw error;});
  return reading;
}
