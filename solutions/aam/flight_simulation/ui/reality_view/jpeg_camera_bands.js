// A baseline JPEG can restart its DC predictors at MCU boundaries. Each band
// starts with those predictors at zero and uses the same quantisation and codes.
function scan(bytes) {
  const word = i => (bytes[i] << 8) | bytes[i + 1];
  if (word(0) !== 0xffd8 || word(bytes.length - 2) !== 0xffd9) throw Error('Incomplete camera JPEG');
  let heightAt, width, height, mcuWidth, mcuHeight;
  for (let i = 2; i + 4 < bytes.length;) {
    const marker = word(i), end = i + 2 + word(i + 2);
    if (end <= i + 3 || end > bytes.length - 2) break;
    if (marker === 0xffc0) {
      heightAt = i + 5;
      height = word(heightAt); width = word(heightAt + 2);
      const components = bytes[i + 9];
      if (bytes[i + 4] !== 8 || components !== 3) break;
      const factors = [bytes[i + 11], bytes[i + 14], bytes[i + 17]];
      mcuWidth = 8 * Math.max(...factors.map(v => v >> 4));
      mcuHeight = 8 * Math.max(...factors.map(v => v & 15));
    }
    if (marker === 0xffdd) break;
    if (marker === 0xffda && heightAt && mcuWidth && mcuHeight) {
      return {heightAt, width, height, mcuWidth, mcuHeight, scanAt:i, dataAt:end};
    }
    i = end;
  }
  throw Error('Unsupported camera JPEG scan');
}

export function joinCameraBands(bands, width, height, asBytes = false) {
  const first = bands[0], frame = scan(first);
  const interval = Math.ceil(width / frame.mcuWidth) * (frame.height / frame.mcuHeight);
  if (frame.width !== width || frame.height * bands.length !== height ||
      frame.height % frame.mcuHeight || interval > 65535 || height > 65535) throw Error('Invalid JPEG band dimensions');
  const header = first.slice(0, frame.scanAt);
  new DataView(header.buffer).setUint16(frame.heightAt, height);
  const parts = [header, Uint8Array.of(255, 221, 0, 4, interval >> 8, interval & 255),
    first.subarray(frame.scanAt, frame.dataAt)];
  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    if (i > 0) {
      // A different Huffman table would corrupt all following blocks.
      if (band.length <= frame.dataAt + 2 || !first.subarray(0, frame.dataAt).every((v, j) => band[j] === v) ||
          band[band.length - 2] !== 255 || band[band.length - 1] !== 217) throw Error('Different JPEG band encoding');
      parts.push(Uint8Array.of(255, 208 + ((i - 1) % 8)));
    }
    parts.push(band.subarray(frame.dataAt, -2));
  }
  parts.push(Uint8Array.of(255, 217));
  if (asBytes) {
    const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.length; }
    return result;
  }
  return new Blob(parts, {type:'image/jpeg'});
}
