// Which of the cut-out regions a tile of the city has to look at.
//
// The streamed city is cut away inside the outlines of the vertiports and of the buildings they stand in
// (clip_regions.js groups 131 outlines into 33 regions). Cesium 1.143 finds the region of a corner by going through
// every region for every corner of every tile, with a texture read for each. Over Jamsil that is 1.19 million corners
// times 33, every frame, and it was half the time the graphics card spent on the city: 27 to 36 ms of a frame on an
// office laptop, 14 without it (measured 2026-12-28 with the card's own clock).
//
// A tile is a few hundred metres across and meets one region, seldom two, and most tiles meet none. So each tile is
// told the first and the last region its bounding sphere can touch, and its corners go through those only. A corner in
// a region finds the same region as before; a tile that meets none leaves the loop at once and is not cut, as before.
// The numbers are a uniform, not a constant of the shader: every tile keeps the one program (clipping_memo.js).
//
// Only a collection marked `aerodtAlwaysClip` and not inverse; every other one is the engine's. If the engine's shader
// is not the one this was written against, nothing is changed.
//
// Display only. Revalidate against the Cesium source when upgrading (ModelClippingPolygonsPipelineStage,
// ClippingPolygonCollection's packed extents, czm_approximateSphericalCoordinates).

const LOOP = 'for (int regionIndex = 0; regionIndex < CLIPPING_POLYGON_REGIONS_LENGTH; regionIndex++)';
const NEAR = 'for (int regionIndex = u_aerodtClipRegions.x; regionIndex < u_aerodtClipRegions.y; regionIndex++)';
// The engine's quick arc tangent, on both sides, strays from the true one by up to a twentieth over a short way.
const SPREAD = 1.2;

// The engine's vertex function with the loop kept to the tile's own regions, or null when it is another function.
export function nearRegionsShader(text) {
  return typeof text === 'string' && text.split(LOOP).length === 2 ? text.replace(LOOP, NEAR) : null;
}

// The first region a sphere can touch and the one after the last, of `count` regions packed as the engine packs them:
// south, west, one over the height, one over the width, in its own quick latitude and longitude.
export function regionsNear(sphere, extents, count, arcTangent, result = {x: 0, y: 0}) {
  result.x = 0; result.y = count;
  const centre = sphere?.center, radius = sphere?.radius;
  if (!centre || !(radius >= 0) || !extents || extents.length < count * 4) return result;
  const across = Math.hypot(centre.x, centre.y), away = Math.hypot(across, centre.z);
  if (!(across > radius) || !Number.isFinite(away)) return result;
  const high = Math.asin(radius / away) * SPREAD, wide = Math.asin(radius / across) * SPREAD;
  const latitude = arcTangent(across, centre.z), longitude = arcTangent(centre.x, centre.y);
  if (!(Math.abs(longitude) + wide < Math.PI)) return result;
  let first = count, end = 0;
  for (let index = 0, at = 0; index < count; index++, at += 4) {
    const south = extents[at], west = extents[at + 1];
    if (latitude + high < south || latitude - high > south + 1 / extents[at + 2]
      || longitude + wide < west || longitude - wide > west + 1 / extents[at + 3]) continue;
    if (index < first) first = index;
    end = index + 1;
  }
  if (end === 0) first = 0;
  result.x = first; result.y = end;
  return result;
}

export function installNearRegions(C) {
  const stage = C?.ModelClippingPolygonsPipelineStage, whole = stage?.process, arcTangent = C?.Math?.fastApproximateAtan2;
  if (typeof whole !== 'function' || typeof arcTangent !== 'function' || !C.ShaderDestination || !C.Cartesian2 || !C.SceneMode) return null;
  if (stage.aerodtNearRegions) return stage.aerodtNearRegions;
  const flat3D = C.SceneMode.SCENE3D, vertex = C.ShaderDestination.VERTEX, everything = new C.Cartesian2();
  // `off` is for a check against the engine's own way: every tile goes through every region again.
  const kit = {off: false, stats: {tiles: 0, answers: 0},
    uninstall() {stage.process = whole; delete stage.aerodtNearRegions;}};
  let seen, made = null;
  function near(model, collection, frameState) {
    const extents = collection._extentsFloat32View, count = collection.extentsCount, matrix = model.modelMatrix;
    if (kit.off || frameState?.mode !== flat3D || !extents || !matrix) {everything.x = 0; everything.y = count; return everything;}
    // Changed in place, but packed only at the start of the next picture (clip_tileset.js): a press on the map before that
    // still reads the old list, and what comes of it must not stand for the new one, which has the same revision.
    const revision = collection._totalPositions < 0 ? null : collection.aerodtRevision;
    let kept = model.aerodtNearRegions;
    if (!kept || kept.extents !== extents || kept.revision !== revision || kept.count !== count || kept.x !== matrix[12] || kept.y !== matrix[13] || kept.z !== matrix[14]) {
      kept ??= model.aerodtNearRegions = {range: new C.Cartesian2()};
      kept.extents = extents; kept.revision = revision; kept.count = count; kept.x = matrix[12]; kept.y = matrix[13]; kept.z = matrix[14];
      regionsNear(model.boundingSphere, extents, count, arcTangent, kept.range);
      kit.stats.answers++;
    }
    return kept.range;
  }
  stage.process = function (renderResources, model, frameState) {
    const collection = model?.clippingPolygons, builder = renderResources?.shaderBuilder;
    if (collection?.aerodtAlwaysClip !== true || collection.inverse || typeof builder?.addVertexLines !== 'function' || typeof builder.addUniform !== 'function') {
      return whole.call(this, renderResources, model, frameState);
    }
    let changed = false;
    const add = builder.addVertexLines;
    builder.addVertexLines = function (lines) {
      if (lines !== seen) {seen = lines; made = nearRegionsShader(lines);}
      if (made !== null) changed = true;
      return add.call(this, made ?? lines);
    };
    try {whole.call(this, renderResources, model, frameState);} finally {delete builder.addVertexLines;}
    if (!changed) return;
    kit.stats.tiles++;
    builder.addUniform('ivec2', 'u_aerodtClipRegions', vertex);
    renderResources.uniformMap = {...renderResources.uniformMap, u_aerodtClipRegions: () => near(model, collection, frameState)};
  };
  return stage.aerodtNearRegions = kit;
}
