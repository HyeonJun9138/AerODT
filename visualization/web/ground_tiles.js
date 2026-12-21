// The ground of a place drawn by AeroDT itself (2026-12-17, the drone field's 광화문광장 first): tiles made from the
// place's ground database (OpenStreetMap read by rules and checked against the national photograph: carriageways at
// the width of their lanes, lane lines, crosswalks, stop lines, curbs, sidewalks, plazas, lawns, tree crowns), by
// project_support/tools/ground_tiles. They are static files under the visual assets, listed in one index, and drawn
// over the photograph inside the place; their edge fades into the photograph.
export const GROUND_TILES_ROOT = '/visual-assets/environment/ground_tiles';
const PLACE = /^[a-z0-9_]{1,64}$/;

// The provider for one place's tiles, from its manifest; null when the manifest is not one this can draw.
export function createGroundTilesProvider(C, place, manifest) {
  const {west, south, east, north} = manifest?.bounds ?? {};
  const levels = [manifest?.minimum_level, manifest?.maximum_level];
  if (!PLACE.test(place) || manifest?.format !== 'webp' || typeof manifest.version !== 'string' || !manifest.version
    || ![west, south, east, north, ...levels].every(Number.isFinite) || !(west < east && south < north)
    || !(levels[0] >= 0 && levels[0] <= levels[1] && levels[1] <= 22)) return null;
  return new C.UrlTemplateImageryProvider({
    url: `${GROUND_TILES_ROOT}/${place}/{z}/{x}/{y}.webp?v=${encodeURIComponent(manifest.version)}`,
    minimumLevel: levels[0], maximumLevel: levels[1],
    rectangle: C.Rectangle.fromDegrees(west, south, east, north),
    tilingScheme: new C.WebMercatorTilingScheme(),
    credit: new C.Credit(String(manifest.credit ?? 'AeroDT')), hasAlphaChannel: true,
  });
}

// The provider for a place that has its own ground, or null (most places have none: one small index says which do).
export async function loadGroundTiles(C, place, {fetch = globalThis.fetch, signal} = {}) {
  if (typeof place !== 'string' || !PLACE.test(place)) return null;
  try {
    const index = await fetch(`${GROUND_TILES_ROOT}/index.json`, {cache: 'no-cache', signal});
    if (!index.ok) return null;
    const listed = (await index.json())?.places?.[place];
    if (!listed) return null;
    const response = await fetch(`${GROUND_TILES_ROOT}/${place}/manifest.json`, {cache: 'no-cache', signal});
    return response.ok ? createGroundTilesProvider(C, place, await response.json()) : null;
  } catch {
    return null;
  }
}
