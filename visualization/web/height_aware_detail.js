// Distant detail where it shows: tiles with tall buildings.
//
// Cesium refines a 3D tile when its screen-space error (geometric error x
// screen height / distance, less the horizon allowance of
// dynamicScreenSpaceError) exceeds the tileset's maximum. Every tile at the
// same distance is judged alike, so seeing further from a flying aircraft
// meant refining the low-rise districts out there as much as the towers that
// actually stand out on the skyline (operator, 2026-09-23: "높은 건물들 위주로
// 고성능, 낮은거는 좀 흐린 그런 느낌").
//
// A tileset carrying `aerodtDetailShape` has the error of its distant tiles
// weighted by what they hold: the height range of the tile's region (its
// tallest roof above its lowest base: 5-25 m over low-rise blocks, 80-300 m
// where towers stand, measured over Yongsan and Yeongdeungpo). Tall tiles
// count the raw error `tallFactor` times, low ones `lowFactor` times, blended
// in from `nearM` to `farM` from the camera, so nothing near the camera
// changes. Display only; the tile data, positions and the tileset's own
// maximum are untouched. Revalidate against the Cesium source when upgrading.
export const VWORLD_DETAIL_SHAPE = Object.freeze({nearM: 1200, farM: 3500, lowM: 25, tallM: 90, lowFactor: .5, tallFactor: 1.6});
// The balanced city keeps foreground photos and distant silhouettes at the
// same LOD whether turning or still. V-World's direct-to-desired traversal
// often has no resident coarse atlas to switch to just for a turn.
export const VWORLD_BALANCED_DETAIL = Object.freeze({
  ...VWORLD_DETAIL_SHAPE, nearM: 700, farM: 2700, lowFactor: .32, tallFactor: .73, standInFloor: .42,
});

const smoothstep = (lo, hi, x) => {const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t);};

// The tile's own region, else its content's: top minus bottom (metres).
export function tileRelief(tile) {
  const region = tile?._header?.boundingVolume?.region ?? tile?._header?.content?.boundingVolume?.region;
  return Array.isArray(region) && region.length === 6 && Number.isFinite(region[5] - region[4]) ? region[5] - region[4] : NaN;
}

// How much of the raw error a tile at `distance` with `relief` counts.
export function detailFactor(shape, distance, relief) {
  if (!(distance > shape.nearM) || !Number.isFinite(relief)) return 1;
  const far = smoothstep(shape.nearM, shape.farM, distance), tall = smoothstep(shape.lowM, shape.tallM, relief);
  return 1 + far * (tall * (shape.tallFactor - 1) + (1 - tall) * (shape.lowFactor - 1));
}

export function shapeTileDetail(C) {
  const proto = C?.Cesium3DTile?.prototype;
  if (!proto || typeof proto.getScreenSpaceError !== 'function') return null;
  if (proto.aerodtDetailShaping) return proto.aerodtDetailShaping;
  const original = proto.getScreenSpaceError, SCENE3D = C.SceneMode?.SCENE3D;
  const stats = {shaped: 0};
  proto.getScreenSpaceError = function (frameState, useParentGeometricError, progressiveResolutionHeightFraction) {
    const error = original.call(this, frameState, useParentGeometricError, progressiveResolutionHeightFraction);
    const shape = this._tileset?.aerodtDetailShape;
    if (!shape || frameState?.mode !== SCENE3D) return error;
    let relief = this.aerodtRelief;
    if (relief === undefined) relief = this.aerodtRelief = tileRelief(this);
    // The wide preset promotes even a distant low-rise prism to a photo mesh.
    // Balanced can keep that prism instead of loading its coarse B_0 atlas.
    // Inside nearM, detailFactor is still one for both presets.
    const floor = this._header?.extras?.aerodtFar === true ? (shape.standInFloor ?? 1) : 0;
    const distance = this._distanceToCamera, factor = Math.max(detailFactor(shape, distance, relief), floor);
    const denominator = frameState.camera?.frustum?.sseDenominator;
    if (factor === 1 || !(denominator > 0)) return error;
    // Cesium's error before its horizon allowance: only that part is weighted.
    const geometricError = useParentGeometricError ? (this.parent ? this.parent.geometricError : this._tileset._scaledGeometricError) : this.geometricError;
    const height = frameState.context.drawingBufferHeight * (progressiveResolutionHeightFraction ?? 1);
    const raw = geometricError * height / (Math.max(distance, 1e-7) * denominator) / frameState.pixelRatio;
    stats.shaped++;
    return error + (factor - 1) * raw;
  };
  const handle = {
    stats() {return {...stats};},
    release() {
      if (proto.getScreenSpaceError !== original) proto.getScreenSpaceError = original;
      delete proto.aerodtDetailShaping;
    },
  };
  proto.aerodtDetailShaping = handle;
  return handle;
}
