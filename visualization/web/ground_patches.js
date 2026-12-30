// Ground the aerial photograph does not show: the two civil airports are painted over in it with broad
// smears of colour. Their outlines, traced on that photograph, are laid over it as a map layer of
// their own, and the ground's stage (ground_surface.js) puts natural grassland in their place.
//
// A layer and not a shape in the stage, because what the map knows of these places (runways, aprons) may
// be painted over the photograph by another layer: whatever lies above this one hides it.
//
// A square of the layer holds one colour, and in its alpha how far each pixel is inside the outline. Where
// the stage does not run, that is a plain green field.
export const PATCH = Object.freeze({
  colour: Object.freeze([88, 104, 64]),
  reachM: 64,         // the alpha runs from none to its most over twice this, half of it on the outline
  most: 250,          // a photograph's own pixels are always 255
  size: 128, maximumLevel: 14,
});

export const PATCHES = Object.freeze({
  gimpo: [
    [126.77657,37.57519],[126.77693,37.57509],[126.77758,37.57466],[126.78918,37.56551],[126.78951,37.56555],[126.78979,37.56568],[126.79042,37.56565],[126.79121,37.56596],
    [126.79160,37.56602],[126.79203,37.56577],[126.79224,37.56579],[126.80114,37.57283],[126.80135,37.57290],[126.80201,37.57245],[126.80234,37.57240],[126.80336,37.57129],
    [126.80409,37.56876],[126.80420,37.56811],[126.80411,37.56777],[126.80236,37.56627],[126.80028,37.56468],[126.79962,37.56432],[126.79807,37.56303],[126.79684,37.56253],
    [126.79672,37.56234],[126.79674,37.56139],[126.79695,37.56126],[126.79826,37.56133],[126.79966,37.56129],[126.80006,37.56142],[126.80064,37.56129],[126.80355,37.55911],
    [126.80508,37.55777],[126.80568,37.55768],[126.80620,37.55785],[126.80662,37.55768],[126.80665,37.55724],[126.80693,37.55658],[126.80804,37.55563],[126.80858,37.55535],
    [126.80968,37.55439],[126.81258,37.55216],[126.81265,37.55199],[126.81555,37.54969],[126.81600,37.54924],[126.81605,37.54905],[126.81593,37.54890],[126.81565,37.54866],
    [126.81521,37.54850],[126.81323,37.54659],[126.81196,37.54524],[126.81144,37.54435],[126.81020,37.54351],[126.80980,37.54342],[126.80916,37.54310],[126.80859,37.54297],
    [126.80405,37.54286],[126.80325,37.54270],[126.80288,37.54284],[126.80265,37.54307],[126.80271,37.54373],[126.80248,37.54419],[126.79991,37.54641],[126.79978,37.54700],
    [126.79965,37.54713],[126.79547,37.55047],[126.79523,37.55056],[126.79459,37.55030],[126.79347,37.54932],[126.79003,37.55197],[126.78971,37.55208],[126.78939,37.55193],
    [126.78862,37.55115],[126.78834,37.55130],[126.78826,37.55145],[126.78845,37.55186],[126.78811,37.55230],[126.78715,37.55314],[126.78692,37.55440],[126.78508,37.55590],
    [126.78451,37.55611],[126.78346,37.55705],[126.78319,37.55746],[126.78189,37.55847],[126.78172,37.55937],[126.78135,37.55965],[126.78113,37.56062],[126.78061,37.56139],
    [126.78069,37.56185],[126.77640,37.56527],[126.77624,37.56538],[126.77569,37.56536],[126.77523,37.56567],[126.77424,37.56648],[126.77409,37.56709],[126.77397,37.56723],
    [126.77289,37.56803],[126.77216,37.56813],[126.77099,37.56904],[126.77020,37.56980],[126.77020,37.56997],[126.77062,37.57048],[126.77398,37.57312],[126.77415,37.57344],
    [126.77441,37.57368],[126.77473,37.57388],[126.77553,37.57398],[126.77567,37.57410],[126.77570,37.57452],
  ],
  incheon: [
    [126.44198,37.49616],[126.44556,37.49472],[126.44992,37.49329],[126.45101,37.49269],[126.45226,37.49227],[126.45307,37.49222],[126.45374,37.49233],[126.45428,37.49260],
    [126.45470,37.49261],[126.45673,37.49132],[126.46194,37.48559],[126.46174,37.48528],[126.46215,37.48470],[126.46242,37.48446],[126.46286,37.48450],[126.46463,37.48248],
    [126.46468,37.48212],[126.46557,37.48101],[126.46598,37.48083],[126.46715,37.47972],[126.46909,37.47749],[126.46892,37.47721],[126.46904,37.47708],[126.46947,37.47711],
    [126.47182,37.47442],[126.47187,37.47406],[126.47259,37.47326],[126.47311,37.47295],[126.47559,37.47016],[126.47569,37.47001],[126.47552,37.46969],[126.47564,37.46956],
    [126.47604,37.46960],[126.47778,37.46777],[126.48164,37.46310],[126.48197,37.46292],[126.48244,37.46234],[126.48247,37.46200],[126.48221,37.46122],[126.48168,37.46082],
    [126.48130,37.46073],[126.48063,37.45967],[126.47988,37.45933],[126.47880,37.45855],[126.47895,37.45781],[126.47886,37.45748],[126.47911,37.45718],[126.47912,37.45669],
    [126.47935,37.45655],[126.47927,37.45631],[126.47495,37.45387],[126.47437,37.45374],[126.47354,37.45321],[126.47335,37.45315],[126.47273,37.45359],[126.47200,37.45361],
    [126.46904,37.45201],[126.46889,37.45171],[126.46908,37.45144],[126.47146,37.44894],[126.47185,37.44877],[126.47164,37.44852],[126.46787,37.44643],[126.46798,37.44638],
    [126.46759,37.44630],[126.46737,37.44656],[126.46739,37.44677],[126.46492,37.44951],[126.46433,37.44937],[126.46097,37.44751],[126.46025,37.44765],[126.45956,37.44806],
    [126.45670,37.44913],[126.45554,37.44940],[126.45525,37.44922],[126.45491,37.44932],[126.45461,37.44968],[126.45440,37.44968],[126.45421,37.44947],[126.45201,37.44915],
    [126.45116,37.44875],[126.45008,37.44782],[126.44941,37.44675],[126.44952,37.44625],[126.44932,37.44579],[126.44914,37.44392],[126.44959,37.44199],[126.44996,37.44173],
    [126.44976,37.44110],[126.44881,37.44015],[126.44880,37.43990],[126.44865,37.43980],[126.44831,37.43990],[126.44751,37.43944],[126.44744,37.43919],[126.44757,37.43889],
    [126.44797,37.43881],[126.44856,37.43821],[126.44862,37.43766],[126.44914,37.43755],[126.45008,37.43637],[126.44973,37.43598],[126.44912,37.43580],[126.44918,37.43550],
    [126.44893,37.43515],[126.44757,37.43422],[126.44719,37.43432],[126.44607,37.43350],[126.44581,37.43347],[126.44570,37.43321],[126.44393,37.43289],[126.44339,37.43263],
    [126.44297,37.43284],[126.44135,37.43320],[126.43998,37.43384],[126.43887,37.43479],[126.43368,37.44091],[126.43325,37.44087],[126.43192,37.44152],[126.43169,37.44179],
    [126.43163,37.44234],[126.43106,37.44300],[126.43119,37.44327],[126.42745,37.44767],[126.42719,37.44832],[126.42682,37.44871],[126.42542,37.44988],[126.42513,37.44990],
    [126.42427,37.45062],[126.42371,37.45134],[126.42329,37.45145],[126.42089,37.45318],[126.41936,37.45503],[126.41840,37.45585],[126.41770,37.45671],[126.41585,37.45804],
    [126.41515,37.45840],[126.41488,37.45841],[126.41417,37.45901],[126.41345,37.45911],[126.41319,37.45961],[126.41281,37.45952],[126.41263,37.45961],[126.41248,37.45971],
    [126.41251,37.46000],[126.41128,37.46085],[126.41013,37.46150],[126.40974,37.46134],[126.40903,37.46166],[126.40910,37.46229],[126.40872,37.46249],[126.40745,37.46284],
    [126.40580,37.46303],[126.40554,37.46292],[126.40323,37.46363],[126.40241,37.46375],[126.40191,37.46415],[126.40163,37.46411],[126.40152,37.46444],[126.40069,37.46517],
    [126.40044,37.46564],[126.39937,37.46684],[126.39491,37.47146],[126.39415,37.47262],[126.39187,37.47512],[126.39179,37.47561],[126.39114,37.47685],[126.39154,37.47793],
    [126.39220,37.47909],[126.39308,37.47987],[126.39571,37.48119],[126.40259,37.48520],[126.40835,37.48831],[126.40957,37.48919],[126.41083,37.48970],[126.41177,37.49033],
    [126.41368,37.49121],[126.41389,37.49152],[126.41544,37.49226],[126.41678,37.49267],[126.41861,37.49294],[126.42020,37.49362],[126.42173,37.49449],[126.42309,37.49483],
    [126.43063,37.49551],[126.43791,37.49596],[126.43972,37.49624],[126.44114,37.49628],
  ],
});

const EARTH = 6378137, RADIANS = Math.PI / 180;
const across = longitude => (longitude + 180) / 360, down = latitude => (1 - Math.asinh(Math.tan(latitude * RADIANS)) / Math.PI) / 2;

// The bounds of an outline in degrees, let out by the reach of its soft edge.
export function patchBounds(outline) {
  let west = 180, south = 90, east = -180, north = -90;
  for (const [x, y] of outline) {west = Math.min(west, x); east = Math.max(east, x); south = Math.min(south, y); north = Math.max(north, y);}
  const high = PATCH.reachM / (EARTH * RADIANS), wide = high / Math.cos(north * RADIANS);
  return {west: west - wide, south: south - high, east: east + wide, north: north + high};
}

// Metres from a point to the side of an outline between two of its corners, squared.
function toSide(px, py, [ax, ay], [bx, by]) {
  const ex = bx - ax, ey = by - ay, wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey))), gx = wx - ex * t, gy = wy - ey * t;
  return gx * gx + gy * gy;
}

// One square of the web's map grid as RGBA pixels, or null where the outline is nowhere near.
export function patchSquare(outline, x, y, level, size = PATCH.size) {
  const wide = 2 ** level, {reachM, most, colour} = PATCH;
  // Metres to one unit of the map's own square world, at this latitude.
  const metres = 2 * Math.PI * EARTH / Math.cosh(Math.PI * (1 - 2 * (y + .5) / wide)), step = metres / wide / size;
  const corners = outline.map(([lon, lat]) => [(across(lon) - x / wide) * metres, (down(lat) - y / wide) * metres]);
  // The alpha saturates one reach from a side. Only pixels in that
  // side's expanded rectangle need a distance. Row crossings still use
  // the entire outline (the nearest side may be outside this square).
  const sides = corners.map((b, k) => {
    const a = corners[(k || corners.length) - 1];
    return {a, b, top: Math.min(a[1], b[1]) - reachM, bottom: Math.max(a[1], b[1]) + reachM,
      first: Math.max(0, Math.floor((Math.min(a[0], b[0]) - reachM) / step)),
      last: Math.min(size-1, Math.floor((Math.max(a[0], b[0]) + reachM) / step))};
  });
  const pixels = new Uint8Array(size * size * 4), crossed = [], distances = new Float64Array(size);
  const limit = reachM * reachM;
  let any = false;
  for (let j = 0; j < size; j++) {
    const py = (j + .5) * step;
    crossed.length = 0;
    distances.fill(limit);
    for (const {a, b, first, last, top, bottom} of sides) {
      if (py < top || py > bottom) continue;
      if ((a[1] > py) !== (b[1] > py)) crossed.push(a[0] + (b[0] - a[0]) * (py - a[1]) / (b[1] - a[1]));
      for (let i = first; i <= last; i++) distances[i] = Math.min(distances[i], toSide((i + .5) * step, py, a, b));
    }
    for (let i = 0; i < size; i++) {
      const px = (i + .5) * step;
      let inside = false;
      for (const at of crossed) if (at > px) inside = !inside;
      const depth = Math.sqrt(distances[i]) / reachM, share = Math.round(most * (inside ? 1 + depth : 1 - depth) / 2);
      const at = (j * size + i) * 4;
      pixels[at] = colour[0]; pixels[at + 1] = colour[1]; pixels[at + 2] = colour[2]; pixels[at + 3] = share;
      if (share) any = true;
    }
  }
  return any ? pixels : null;
}

// Only the two fixed masks are reusable. Share read-only RGBA across
// cameras, never a WebGL texture. At most 1 MiB per airport, including
// empty lookups in the limit. The light and grass remain dynamic.
const airportMasks = new Map(Object.values(PATCHES).map(outline => [outline, new Map()]));
function mask(outline, x, y, level) {
  const cache = airportMasks.get(outline);
  if (!cache) return patchSquare(outline, x, y, level);
  const key = [level, x, y].join('/');
  const pixels = cache.has(key) ? cache.get(key) : patchSquare(outline, x, y, level);
  cache.delete(key);
  cache.set(key, pixels);
  if (cache.size > 16) cache.delete(cache.keys().next().value);
  return pixels;
}

// The provider the globe asks for the squares of one outline.
export class PatchSquares {
  constructor(C, outline) {
    const {west, south, east, north} = patchBounds(outline);
    this.outline = outline;
    this.tileWidth = this.tileHeight = PATCH.size;
    this.minimumLevel = 0; this.maximumLevel = PATCH.maximumLevel;
    this.hasAlphaChannel = true;
    this.tilingScheme = new C.WebMercatorTilingScheme();
    this.rectangle = C.Rectangle.fromDegrees(west, south, east, north);
    this.errorEvent = new C.Event();
    this.empty = {width: 1, height: 1, arrayBufferView: new Uint8Array(4)};
  }
  getTileCredits() {return undefined;}
  pickFeatures() {return undefined;}
  requestImage(x, y, level) {
    const pixels = mask(this.outline, x, y, level);
    return Promise.resolve(pixels ? {width: PATCH.size, height: PATCH.size, arrayBufferView: pixels} : this.empty);
  }
}

// Keeps the outlines right above the photograph of a map.
export class GroundPatches {
  constructor(C, viewer) {
    this.layers = viewer.imageryLayers;
    this.mine = Object.values(PATCHES).map(outline => {
      const layer = new C.ImageryLayer(new PatchSquares(C, outline), {show: false});
      // It belongs to the photograph: whatever is painted over that lies over this too.
      layer.aerodtRole = 'ground_patch'; layer.aerodtPhoto = true;
      this.layers.add(layer);
      return layer;
    });
    const again = () => {this.unsorted = true;};
    this.watched = ['layerAdded', 'layerRemoved', 'layerMoved'].map(name => this.layers[name]?.addEventListener?.(again)).filter(Boolean);
    this.unsorted = true;
  }
  update(shown) {
    for (const layer of this.mine) if (layer.show !== shown) layer.show = shown;
    if (!this.unsorted || !shown) return;
    let photo = -1;
    for (let i = 0; i < this.layers.length; i++) {
      const role = this.layers.get(i).aerodtRole;
      if (role === 'world_imagery' || role === 'vworld' && this.layers.get(i).aerodtPhoto === true) photo = i;
    }
    this.mine.forEach((layer, k) => {
      for (let at = this.layers.indexOf(layer); at > photo + 1 + k; at--) this.layers.lower(layer);
      for (let at = this.layers.indexOf(layer); at >= 0 && at < photo; at++) this.layers.raise(layer);
    });
    this.unsorted = false;
  }
  destroy() {
    for (const stop of this.watched) stop();
    if (!this.layers.isDestroyed?.()) for (const layer of this.mine) this.layers.remove(layer, true);
    this.mine = [];
  }
}
