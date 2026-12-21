// Downloaded orthophoto sheets (NGII, 25 cm) served from this computer and drawn over the
// national imagery inside the sheets only (ADR 20261119_orthophoto_imagery). The server says
// where the sheets are and which package it holds; tiles carry that version so a rebuilt
// package never mixes with cached pictures of the old one.
export const ORTHOPHOTO_URL = '/api/visualization/imagery/orthophoto';

export function orthophotoTileUrl(version) {
  return `${ORTHOPHOTO_URL}/{z}/{x}/{y}?v=${encodeURIComponent(version)}`;
}

// A provider for what the server described, or null when it has no package.
export function createOrthophotoProvider(C, metadata) {
  if (!metadata?.enabled) return null;
  const {west, south, east, north} = metadata.bounds ?? {};
  const levels = [metadata.minimum_level, metadata.maximum_level];
  if (![west, south, east, north, ...levels].every(Number.isFinite) || !(west < east && south < north)
      || !(levels[0] <= levels[1]) || typeof metadata.version !== 'string' || !metadata.version) return null;
  return new C.UrlTemplateImageryProvider({
    url: orthophotoTileUrl(metadata.version),
    minimumLevel: levels[0], maximumLevel: levels[1],
    rectangle: C.Rectangle.fromDegrees(west, south, east, north),
    tilingScheme: new C.WebMercatorTilingScheme(),
    credit: new C.Credit(String(metadata.credit ?? '국토지리정보원 정사영상')), hasAlphaChannel: true,
  });
}

export async function loadOrthophotoProvider(C, {fetch = globalThis.fetch} = {}) {
  try {
    const response = await fetch(ORTHOPHOTO_URL, {cache: 'no-store'});
    return response.ok ? createOrthophotoProvider(C, await response.json()) : null;
  } catch {
    return null;
  }
}
