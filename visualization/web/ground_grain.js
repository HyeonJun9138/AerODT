// Blocks, lawn, trodden earth and asphalt from right above, as light and dark alone (attribution.md beside the picture
// says whose photographs they are): what the ground's stage lays over the aerial photograph where the eye is so close
// that the photograph is a smear. Desktops fetch it (914 KB) when approaching the ground or while opening
// the traffic map. Made by tools/visual_assets/build_near_ground.py: a sheet with one of the four in each quarter, since a
// picture of colours would mix them.
//
//   u_grainMap.r  interlocking blocks, some 22 cm long at a repeat of 1.6 m
//   u_grainMap.g  a lawn
//   u_grainMap.b  trodden earth: clods, small stones, crumbs
//   u_grainMap.a  worn asphalt
export const GROUND_GRAIN_URL = '/visual-assets/environment/surface_detail/near_ground.webp';
export const GROUND_GRAIN_SIZE = 1024;
// `slopes` holds how the place on the ground changes to the next pixel and to the next row: at a slant the card then
// reads along the pixel's long side, and blades stay sharp where one size for both sides would be a blur.
export const GROUND_GRAIN_GLSL = `
uniform sampler2D u_grainMap;
vec4 grainAt(vec2 metres, float repeatM, vec4 slopes) {
  slopes /= repeatM;
  return textureGrad(u_grainMap, metres / repeatM, slopes.xy, slopes.zw) - .5;
}
`;

// The four quarters of the sheet into the four channels, a quarter at a time so that no picture has to wait for it.
export function gather(quarter, into, channel) {
  for (let from = 0, to = channel; to < into.length; from += 4, to += 4) into[to] = quarter[from];
  return into;
}
const pause = () => new Promise(done => setTimeout(done, 0));
async function picture(url) {
  const response = await fetch(url);
  if (!response.ok) return null;
  const sheet = await response.blob(), size = GROUND_GRAIN_SIZE, pixels = new Uint8Array(size * size * 4);
  const board = Object.assign(document.createElement('canvas'), {width: size, height: size}).getContext('2d', {willReadFrequently: true});
  if (!board) return null;
  // Cropping the Blob in createImageBitmap decodes the whole WebP four times.
  const bitmap = await createImageBitmap(sheet, {colorSpaceConversion: 'none'});
  try {
    for (let k = 0; k < 4; k++) {
      board.drawImage(bitmap, k % 2 * size, (k >> 1) * size, size, size, 0, 0, size, size);
      gather(board.getImageData(0, 0, size, size).data, pixels, k);
      await pause();
    }
  } finally {bitmap.close?.();}
  return {width: size, height: size, pixels};
}

// One texture for a drawing context, shared by whatever asks and let go with the last of them.
const shared = new WeakMap();

export class GroundGrain {
  constructor(C, scene, {read = picture} = {}) {
    Object.assign(this, {C, scene, read});
    this.uniforms = {u_grainMap: () => this.texture ?? scene.context?.defaultTexture};
  }
  get texture() {return this.held?.texture ?? null;}
  preload(network = globalThis.navigator?.connection) {
    if (!this.scene.aerodtCovered || network?.saveData || /2g|3g/.test(network?.effectiveType)) return;
    this.load(true);
  }
  load(preview = false) {
    if (this.held && (preview || !this.held.retry)) return;
    if (!this.C.Texture || !this.scene.context) return;
    let entry = shared.get(this.scene.context);
    const fetchNow = !entry || (entry.retry && !preview);
    if (!entry) {
      entry = {users: 0, texture: null, gone: false, retry: false};
      shared.set(this.scene.context, entry);
    }
    if (!this.held) {entry.users++; this.held = entry;}
    if (!fetchNow) return;
    // A failed overview must not consume the one normal close-up request.
    // Consume that retry before starting it so two cameras cannot race it.
    entry.retry = false;
    const failed = () => {entry.retry = preview && !entry.gone && !entry.texture;};
    try {
      this.read(GROUND_GRAIN_URL).then(image => {
        try {
          if (!entry.gone && image?.width === GROUND_GRAIN_SIZE && image.height === GROUND_GRAIN_SIZE) {
            entry.texture = this.upload(image);
            this.scene.requestRender?.();
          } else failed();
        } finally {image?.close?.();}
      }).catch(failed);
    } catch {failed();}
  }
  upload(image) {
    const {C} = this, repeat = C.TextureWrap.REPEAT;
    const texture = new C.Texture({context: this.scene.context, pixelFormat: C.PixelFormat.RGBA, pixelDatatype: C.PixelDatatype.UNSIGNED_BYTE,
      flipY: false, preMultiplyAlpha: false, source: image.pixels ? {width: image.width, height: image.height, arrayBufferView: image.pixels} : image,
      sampler: new C.Sampler({wrapS: repeat, wrapT: repeat, minificationFilter: C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
        magnificationFilter: C.TextureMagnificationFilter.LINEAR, maximumAnisotropy: 8})});
    try {texture.generateMipmap();}
    catch (error) {texture.destroy(); throw error;}
    return texture;
  }
  clear() {
    const entry = this.held;
    this.held = null;
    if (!entry || --entry.users > 0) return;
    entry.gone = true;
    shared.delete(this.scene.context);
    if (entry.texture && !entry.texture.isDestroyed?.()) entry.texture.destroy();
  }
}
