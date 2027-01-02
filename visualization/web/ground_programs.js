// How many programs the ground needs.
//
// The engine writes a program for every number of pictures that lie on a tile: two to eleven of them round Seoul, for two
// kinds of corners, and again with shadows. The first half minute of a flight asked for eighteen, each of them two to
// four seconds of a processor's work, and did so on every visit, because a browser keeps only a few megabytes of finished
// ones (2027-01-03). A tile with fewer pictures than a program reads can be drawn with it all the same: each place left
// over gets a picture that lies beside the tile, and the program leaves such a picture before it reads it (groundProgram
// in ground_surface.js). So there are three numbers instead of ten.
export const PICTURE_STEPS = Object.freeze([3, 6, 11]);

// What the engine keeps for each picture of a tile, and what a place without one says. `beside`: no point of the tile lies
// between 2 and -1.
const PLACE = C => {
  const beside = new C.Cartesian4(2, 2, -1, -1), none = new C.Cartesian4(0, 0, 0, 0);
  return {
    dayTextureTranslationAndScale: none, dayTextureTexCoordsRectangle: beside, dayTextureUseWebMercatorT: false,
    dayTextureAlpha: 0, dayTextureNightAlpha: 0, dayTextureDayAlpha: 0, dayTextureBrightness: 1, dayTextureContrast: 1,
    dayTextureHue: 0, dayTextureSaturation: 1, dayTextureOneOverGamma: 1, dayTextureSplit: 0,
  };
};

// Returns how to stop, or null where the engine is not the one this was written for.
export function fewerGroundPrograms(C, globe, steps = PICTURE_STEPS) {
  const provider = globe?._surface?._tileProvider, set = provider?._surfaceShaderSet, get = set?.getShaderProgram;
  if (!C?.VERSION?.startsWith?.('1.143.') || typeof get !== 'function' || !Array.isArray(provider._uniformMaps) || !C.Cartesian4) return null;
  const place = PLACE(C), names = Object.keys(place), units = C.ContextLimits?.maximumTextureImageUnits ?? 16;
  // How many pictures the engine lets a draw read, which reads some things besides them.
  const most = options => units - (options.frameState?.globeTranslucencyState?.numberOfTextureUniforms ?? 0) - 1 -
    (options.showReflectiveOcean ? 1 : 0) - (options.showOceanWaves ? 1 : 0) - (options.enableClippingPlanes ? 1 : 0) -
    (options.enableClippingPolygons ? 2 : 0);
  function getShaderProgram(options) {
    const count = options.numberOfDayTextures, step = count > 0 ? Math.min(steps.find(n => n >= count) ?? 0, most(options)) : 0;
    const own = step > count && provider._uniformMaps[provider._usedDrawCommands - 1]?.properties;
    const empty = own && options.frameState?.context?.defaultTexture;
    if (!empty || own.dayTextures?.length !== count) return get.call(this, options);
    for (let i = count; i < step; i++) {
      own.dayTextures[i] = empty;
      for (const name of names) own[name][i] = place[name];
      // These two the engine fills in place, so they have to be the tile's own.
      (own.dayTextureCutoutRectangles[i] ??= new C.Cartesian4()).x = 0;
      (own.colorsToAlpha[i] ??= new C.Cartesian4()).w = -1;
    }
    options.numberOfDayTextures = step;
    try {return get.call(this, options);} finally {options.numberOfDayTextures = count;}
  }
  set.getShaderProgram = getShaderProgram;
  return () => {if (set.getShaderProgram === getShaderProgram) set.getShaderProgram = get;};
}
