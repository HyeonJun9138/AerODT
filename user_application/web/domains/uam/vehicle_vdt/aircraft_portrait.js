// The aircraft's picture on the model desk. A package portrait painted on a flat studio backdrop is cut out of
// it (the backdrop made clear, the rim softened) and trimmed to the aircraft, so the aircraft stands large on the
// desk's own light ground in either theme. A picture that already has a clear ground is only trimmed; one this
// cannot read is shown as it is.
const NEAR = 14;      // largest channel difference under which a pixel is the backdrop's colour
const PATCH = 120;    // backdrop-coloured pixels joined in fewer than this stay: a grey part of the aircraft
const RIM = 2;        // pixels around a cleared patch whose cover is worked out
const MARGIN = 0.035; // clear border kept around the trimmed aircraft, as a share of its longer side

const difference = (data, at, back) => Math.max(Math.abs(data[at] - back[0]), Math.abs(data[at + 1] - back[1]), Math.abs(data[at + 2] - back[2]));

// What the four corners say about the ground: 'clear' when they are transparent, the backdrop's [r, g, b] when
// they are one opaque colour, null when the picture has no flat ground to cut.
export function backdropOf(data, width, height) {
  const corners = [0, width - 1, (height - 1) * width, height * width - 1].map(pixel => pixel * 4);
  if (corners.every(at => data[at + 3] < 8)) return 'clear';
  if (corners.some(at => data[at + 3] < 250)) return null;
  const back = [0, 1, 2].map(channel => Math.round(corners.reduce((sum, at) => sum + data[at + channel], 0) / 4));
  return corners.every(at => difference(data, at, back) <= 6) ? back : null;
}

// Makes the backdrop clear, in place. A pixel of the backdrop's colour is cleared when it belongs to a patch of
// PATCH pixels or more (the ground round the aircraft and the ground seen through it). Each pixel of the rim
// round a cleared patch is then given the cover its colour shows: how far it lies from the backdrop towards the
// most aircraft-like pixel beside it, whose colour it takes. Answers how many pixels were cleared.
export function cutBackdrop(data, width, height, back) {
  const total = width * height, state = new Uint8Array(total);   // 1 backdrop-coloured, 2 cleared
  for (let pixel = 0; pixel < total; pixel++) if (difference(data, pixel * 4, back) <= NEAR) state[pixel] = 1;
  const patch = new Int32Array(total);
  let cleared = 0;
  for (let seed = 0; seed < total; seed++) {
    if (state[seed] !== 1) continue;
    // Each pixel enters this queue once. Its visited prefix doubles as the list to keep or clear.
    let count = 0;
    patch[count++] = seed; state[seed] = 3;
    for (let head = 0; head < count; head++) {
      const pixel = patch[head], x = pixel % width;
      if (x > 0 && state[pixel - 1] === 1) {state[pixel - 1] = 3; patch[count++] = pixel - 1;}
      if (x < width - 1 && state[pixel + 1] === 1) {state[pixel + 1] = 3; patch[count++] = pixel + 1;}
      if (pixel >= width && state[pixel - width] === 1) {state[pixel - width] = 3; patch[count++] = pixel - width;}
      if (pixel + width < total && state[pixel + width] === 1) {state[pixel + width] = 3; patch[count++] = pixel + width;}
    }
    const keep = count < PATCH;
    for (let i = 0; i < count; i++) state[patch[i]] = keep ? 0 : 2;
    if (!keep) cleared += count;
  }
  const source = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      if (state[pixel] === 2) {data[pixel * 4 + 3] = 0; continue;}
      const top = Math.max(0, y - RIM), bottom = Math.min(height - 1, y + RIM);
      const left = Math.max(0, x - RIM), right = Math.min(width - 1, x + RIM);
      let beside = false;
      for (let row = top; row <= bottom && !beside; row++) {
        for (let column = left; column <= right; column++) if (state[row * width + column] === 2) {beside = true; break;}
      }
      if (!beside) continue;
      let far = pixel * 4, farthest = -1;
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= right; column++) {
          const other = row * width + column;
          if (state[other] === 2) continue;
          const distance = difference(source, other * 4, back);
          if (distance > farthest) {farthest = distance; far = other * 4;}
        }
      }
      // Cover: this pixel's step from the backdrop, measured along the step the aircraft's own colour takes.
      let along = 0, whole = 0;
      for (let channel = 0; channel < 3; channel++) {
        const step = source[far + channel] - back[channel];
        along += (source[pixel * 4 + channel] - back[channel]) * step; whole += step * step;
      }
      const cover = whole > 0 ? Math.min(1, Math.max(0, along / whole)) : 0;
      const at = pixel * 4;
      data[at] = source[far]; data[at + 1] = source[far + 1]; data[at + 2] = source[far + 2];
      data[at + 3] = Math.round(255 * cover);
    }
  }
  return cleared;
}

// The box round everything that is not clear: {x, y, width, height}, or null when nothing is left.
export function coveredBox(data, width, height) {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 24) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left) return null;
  const pad = Math.round(Math.max(right - left, bottom - top) * MARGIN);
  const x = Math.max(0, left - pad), y = Math.max(0, top - pad);
  return {x, y, width: Math.min(width, right + pad + 1) - x, height: Math.min(height, bottom + pad + 1) - y};
}

const made = new WeakMap();

// The picture at `url` as a canvas of the aircraft alone, or null when it is better shown as it is.
// One picture is worked out once; the same canvas is handed back after that.
export function aircraftPortrait(document, url, signal) {
  if (!made.has(document)) made.set(document, new Map());
  const cache = made.get(document);
  if (!cache.has(url)) cache.set(url, cut(document, url, signal).catch(() => {
    cache.delete(url);
    return null;
  }));
  return cache.get(url);
}

// Called in a one-shot worker when possible. The same calculation is used without a worker.
export function trimPortrait(pixels) {
  const {data, width, height} = pixels;
  const back = backdropOf(data, width, height);
  if (!back) return null;
  if (back !== 'clear' && cutBackdrop(data, width, height, back) < width * height / 5) return null;
  return coveredBox(data, width, height);
}

async function processPixels(window, pixels, signal) {
  if (!window.Worker) return {pixels, box:trimPortrait(pixels)};
  let worker;
  try {worker = new window.Worker(new URL('./aircraft_portrait_worker.js', import.meta.url), {type:'module'});}
  catch {return {pixels, box:trimPortrait(pixels)};}
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, {once:true});
      worker.onmessage = event => resolve(event.data);
      worker.onerror = worker.onmessageerror = reject;
      worker.postMessage(pixels, [pixels.data.buffer]);
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
    worker.terminate();
  }
}

async function cut(document, url, signal) {
  const window = document.defaultView;
  if (!window?.Image) return null;
  const image = new window.Image();
  image.decoding = 'async'; image.src = url;
  await image.decode();
  signal?.throwIfAborted();
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height || width * height > 4e6) return null;
  const whole = document.createElement('canvas');
  whole.width = width; whole.height = height;
  const context = whole.getContext('2d', {willReadFrequently: true});
  context.drawImage(image, 0, 0);
  const {pixels, box} = await processPixels(window, context.getImageData(0, 0, width, height), signal);
  if (!box) return null;
  context.putImageData(pixels, 0, 0);
  const canvas = document.createElement('canvas');
  canvas.width = box.width; canvas.height = box.height;
  canvas.getContext('2d').drawImage(whole, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  return canvas;
}
