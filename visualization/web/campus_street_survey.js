import {CampusForecourtStone} from './campus_forecourt_stone.js';

// Replace photographed vehicle footprints with pavement sampled from a vacant part of the same street.
const tileSize = 256;
import {aerialPhotoUrl} from './photo_ground_frame.js';
export {aerialPhotoUrl,GroundFrame as CampusGroundFrame,wgs84EccentricitySquared} from './photo_ground_frame.js';

const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

export function photoChecksum(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

const tileKey = (x, y) => Math.floor(x / tileSize) + '/' + Math.floor(y / tileSize);

export function surveyPixelNE(frame,zoom,x,y){
  const side=tileSize*2**zoom;
  return frame.ne((x/side*2-1)*Math.PI,Math.atan(Math.sinh(Math.PI*(1-2*y/side))));
}

function boxTiles(x, y, r) {
  return new Set([tileKey(x-r, y-r), tileKey(x+r, y-r), tileKey(x-r, y+r), tileKey(x+r, y+r)]);
}

function readPixels(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = tileSize;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(bitmap, 0, 0);
  return {canvas, ctx, pixels: ctx.getImageData(0, 0, tileSize, tileSize)};
}

// Reconstruct the photographed paint edge at display sampling density. At the centre
// of a bar and far outside it the original exposure, including wear and shadows, survives.
function edgeCoverage(distance, transition) {
  const t = Math.min(1, Math.max(0, .5 + distance / (2 * transition)));
  return t*t*(3-2*t);
}

export function sharpenPaint(pixels, size, tileX, tileY, bar) {
  const scale = size/tileSize, left = tileX*tileSize, top = tileY*tileSize;
  const {x,y,halfLength,halfWidth,cos,sin,contrast} = bar;
  const ex = Math.abs(cos)*halfLength+Math.abs(sin)*halfWidth+1.65;
  const ey = Math.abs(sin)*halfLength+Math.abs(cos)*halfWidth+1.65;
  const x0 = Math.max(0,Math.floor((x-ex-left)*scale)), x1 = Math.min(size,Math.ceil((x+ex-left)*scale));
  const y0 = Math.max(0,Math.floor((y-ey-top)*scale)), y1 = Math.min(size,Math.ceil((y+ey-top)*scale));
  for (let py=y0;py<y1;py++) {
    const dy=top+(py+.5)/scale-y;
    for (let px=x0;px<x1;px++) {
      const dx=left+(px+.5)/scale-x;
      const longitudinal=halfLength-Math.abs(dx*cos+dy*sin);
      const transverse=halfWidth-Math.abs(-dx*sin+dy*cos);
      const sharp=edgeCoverage(longitudinal,.32)*edgeCoverage(transverse,.32);
      const blurred=edgeCoverage(longitudinal,1.30)*edgeCoverage(transverse,1.30);
      const delta=.92*(sharp-blurred),offset=4*(py*size+px);
      for(let c=0;c<3;c++)pixels[offset+c]+=delta*contrast[c];
    }
  }
}

function roadSurface(image,tileX,tileY,bars) {
  const canvas=document.createElement('canvas');
  const size=tileSize*4;canvas.width=canvas.height=size;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,0,0,size,size);
  const pixels=ctx.getImageData(0,0,size,size);
  for(const bar of bars)sharpenPaint(pixels.data,size,tileX,tileY,bar);
  ctx.putImageData(pixels,0,0);
  return canvas;
}

// Ground and donor coordinates stay in native provider pixels even when a footprint crosses a tile edge.
export function paintFootprint(dest, tileX, tileY, point, group, sources) {
  const [halfLength, halfWidth] = group.halves;
  const {sin, cos, radius, donor} = group;
  const left = tileX * tileSize, top = tileY * tileSize;
  const x0 = Math.max(0, Math.floor(point.x - left - radius));
  const x1 = Math.min(tileSize-1, Math.ceil(point.x - left + radius));
  const y0 = Math.max(0, Math.floor(point.y - top - radius));
  const y1 = Math.min(tileSize-1, Math.ceil(point.y - top + radius));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = left + x + .5 - point.x, dy = top + y + .5 - point.y;
      const longitudinal = Math.abs(dx * sin - dy * cos);
      const transverse = Math.abs(dx * cos + dy * sin);
      const edge = Math.min(halfLength - longitudinal, halfWidth - transverse);
      if (edge <= 0) continue;
      const blend = Math.min(1, edge / 1.25);
      const sx = Math.floor(donor[0] + dx), sy = Math.floor(donor[1] + dy);
      const src = sources.get(tileKey(sx, sy));
      const from = 4 * ((sy % tileSize) * tileSize + sx % tileSize), to = 4 * (y * tileSize + x);
      for (let c = 0; c < 3; c++) dest[to+c] += (src[from+c] - dest[to+c]) * blend;
    }
  }
}

export class CampusStreetSurvey {
  constructor(definition) {
    this.zoom = definition.zoom;
    this.signatures = definition.crc32;
    this.byTile = new Map();
    this.paintByTile = new Map();
    this.donors = new Map();
    this.stone = definition.forecourt_stone && new CampusForecourtStone(definition.forecourt_stone, definition.origin_px);
    const [ox, oy] = definition.origin_px;
    for (const crossing of definition.crosswalks??[]) {
      for (const [px,py,length,width,degrees,...contrast] of crossing.bars) {
        const x=ox+px,y=oy+py,angle=degrees*Math.PI/180;
        const bar={x,y,halfLength:length/2,halfWidth:width/2,cos:Math.cos(angle),sin:Math.sin(angle),contrast};
        for(const key of boxTiles(x,y,Math.hypot(length,width)/2+2)){
          if(!this.paintByTile.has(key))this.paintByTile.set(key,[]);
          this.paintByTile.get(key).push(bar);
        }
      }
    }
    this.groups = definition.groups.map(row => {
      const angle = row.heading_deg * Math.PI / 180;
      const donor = [ox + row.donor_px[0], oy + row.donor_px[1]];
      const halves = row.footprint_px.map(v => v / 2);
      const radius = Math.ceil(Math.hypot(...halves)) + 1;
      const group = {id:row.id, kind: row.kind, heading: angle, donor, halves, radius, sin: Math.sin(angle), cos: Math.cos(angle),
        donorTiles: boxTiles(...donor, radius), points: []};
      row.centres.forEach(([px, py, paint], i) => {
        const x = ox + px, y = oy + py;
        const point = {key: row.id + '-' + i, x, y, paint, centreTile: tileKey(x, y)};
        group.points.push(point);
        for (const key of boxTiles(x, y, radius)) {
          if (!this.byTile.has(key)) this.byTile.set(key, []);
          this.byTile.get(key).push({group, point});
        }
      });
      return group;
    });
  }

  position(frame, point) {
    return surveyPixelNE(frame,this.zoom,point.x,point.y);
  }

  async verified(blob, key) {
    return this.signatures[key] === photoChecksum(new Uint8Array(await blob.arrayBuffer()));
  }

  async donorPixels(key, signal) {
    if (this.donors.has(key)) return this.donors.get(key);
    const request = (async () => {
      const [x, y] = key.split('/').map(Number);
      const response = await fetch(aerialPhotoUrl(x, y, this.zoom), {signal});
      if (!response.ok) throw Error('Street photograph HTTP ' + response.status);
      const blob = await response.blob();
      if (!await this.verified(blob, key)) return null;
      const bitmap = await createImageBitmap(blob, {colorSpaceConversion: 'none'});
      try { return readPixels(bitmap).pixels.data; }
      finally { bitmap.close(); }
    })();
    this.donors.set(key, request);
    try { return await request; }
    catch { this.donors.delete(key); return null; }
  }

  // `drawn`: the scene draws this tile's surveyed paint itself (campus_ground_detail.js), so the bars stay as photographed.
  async repair(blob, bitmap, row, signal, drawn = false) {
    const key = row.x + '/' + row.y, items = this.byTile.get(key), bars = drawn ? undefined : this.paintByTile.get(key);
    const stone = this.stone?.tiles.has(key) ? this.stone : undefined;
    if (row.z !== this.zoom || (!items&&!bars&&!stone) || !await this.verified(blob, key)) return {image: bitmap, parked: []};
    if (!items) {
      if (!bars) return {image: bitmap, parked: [], stone};
      const image=roadSurface(bitmap,row.x,row.y,bars);
      bitmap.close();
      return {image,parked:[],stone};
    }
    const {ctx, canvas, pixels} = readPixels(bitmap);
    const sources = new Map(), keys = new Set(items.flatMap(({group}) => [...group.donorTiles]));
    await Promise.all([...keys].map(async k => {
      sources.set(k, k === key ? pixels.data.slice() : await this.donorPixels(k, signal));
    }));
    const parked = [];
    for (const {point, group} of items) {
      if (![...group.donorTiles].every(k => sources.get(k))) continue;
      paintFootprint(pixels.data, row.x, row.y, point, group, sources);
      if (point.centreTile === key && group.kind === 'parked') parked.push(point.key);
    }
    ctx.putImageData(pixels, 0, 0);
    bitmap.close();
    return {image: bars ? roadSurface(canvas,row.x,row.y,bars) : canvas, parked, stone};
  }
}
