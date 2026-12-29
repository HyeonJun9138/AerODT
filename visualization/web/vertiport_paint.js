// Paints a vertiport apron the way an airport is marked: one texture per
// layout with the concrete deck and its panel joints, asphalt taxi lanes with
// yellow centrelines, stand circles with their numbers, FATO and TLOF
// perimeters with the identification letter, and the vertiport name written on
// the empty strip the layout reserves. Everything is drawn in the server
// layout's local metres; nothing about the shape is decided here.
import {cornerRadius, roundedOutline, rotatePoint, rotationOf} from './vertiport_shell.js';
import {taxiDisplay} from './taxi_display.js';
import {handheld, HANDHELD} from './memory_class.js';

export const PAINT = {
  deck: '#999b96', speckleDark: 'rgba(60,64,68,0.028)', speckleLight: 'rgba(255,255,255,0.035)', joint: 'rgba(72,79,80,.28)',
  edge: '#e6e8ea', asphalt: '#353b3e', centreline: '#f2c744', stand: '#f2c744', white: '#f4f4f2',
  fatoTint: {takeoff: 'rgba(77,151,115,0.16)', landing: 'rgba(80,136,172,0.17)', both: 'rgba(245,244,230,0.08)'},
  touchdown: {takeoff:'#586e65', landing:'#586975', both:'#636966'}, seal:'rgba(27,31,30,.28)',
  name: '#f7f7f5', charger: '#2b3a44', chargerPanel: '#3d5261', chargerEdge: '#7fe9f5', bolt: '#ffd54a',
  // The people side: the pad each boarding shelter stands on, marked so the
  // place people come out at reads from above as part of the stand.
  boarding: '#68736c', boardingEdge: '#f7f7f5',
  // What use and weather leave on a deck. None of it is a marking: every one
  // of these is faint enough that a painted line reads straight through it.
  stain: 'rgba(52,50,44,0.045)', bleach: 'rgba(246,242,230,0.05)', grime: 'rgba(44,46,42,0.07)',
  kerb: 'rgba(18,20,22,0.55)', worn: 'rgba(150,150,142,0.07)', rubber: 'rgba(10,11,12,0.07)',
  contact: 'rgba(14,18,20,0.075)',
  shelterWall: '#e8ecee', shelterGlass: '#41616f', shelterGlassTop: '#9fc9d6', shelterDoor: '#1e2c33',
};
// A lightning bolt on the unit square, drawn in canvas coordinates (y down).
const BOLT = [[.10, -.55], [-.35, .08], [-.05, .08], [-.10, .55], [.35, -.08], [.05, -.08]];

// The face of a charging cabinet, the same on every side and on its roof: a
// dark panel inside a bright frame with the mark an electrical point carries.
// One texture serves every cabinet, so it is painted once and shared.
export function paintChargerFace(createCanvas, {pixels = 128} = {}) {
  const canvas = createCanvas(pixels, pixels);
  const ctx = canvas.getContext('2d');
  const inset = pixels * .12;
  ctx.fillStyle = PAINT.charger; ctx.fillRect(0, 0, pixels, pixels);
  ctx.fillStyle = PAINT.chargerPanel; ctx.fillRect(inset, inset, pixels - 2 * inset, pixels - 2 * inset);
  ctx.strokeStyle = PAINT.chargerEdge; ctx.lineWidth = Math.max(1, pixels * .05); ctx.setLineDash([]);
  ctx.strokeRect(inset, inset, pixels - 2 * inset, pixels - 2 * inset);
  ctx.beginPath();
  BOLT.forEach(([bx, by], index) => (index ? ctx.lineTo(pixels / 2 + bx * pixels * .62, pixels / 2 + by * pixels * .62)
    : ctx.moveTo(pixels / 2 + bx * pixels * .62, pixels / 2 + by * pixels * .62)));
  ctx.closePath(); ctx.fillStyle = PAINT.bolt; ctx.fill();
  return {canvas};
}
// The face of a boarding shelter: a glazed front with a doorway people come
// out of, under a solid head band. The same on every side, so one texture
// serves every stand and a shelter reads as a shelter from any angle.
export function paintShelterFace(createCanvas, {pixels = 128} = {}) {
  const canvas = createCanvas(pixels, pixels);
  const ctx = canvas.getContext('2d');
  const M = share => share * pixels;
  ctx.fillStyle = PAINT.shelterWall; ctx.fillRect(0, 0, pixels, pixels);
  // The head band the roof sits on, and the glazed front below it.
  ctx.fillStyle = PAINT.boarding; ctx.fillRect(0, 0, pixels, M(.22));
  ctx.fillStyle = PAINT.shelterGlass; ctx.fillRect(M(.08), M(.26), M(.84), M(.62));
  ctx.fillStyle = PAINT.shelterGlassTop; ctx.fillRect(M(.08), M(.26), M(.84), M(.14));
  // The doorway, which is what says people come out here.
  ctx.fillStyle = PAINT.shelterDoor; ctx.fillRect(M(.34), M(.40), M(.32), M(.48));
  ctx.strokeStyle = PAINT.boardingEdge; ctx.lineWidth = Math.max(1, M(.02)); ctx.setLineDash([]);
  ctx.strokeRect(M(.34), M(.40), M(.32), M(.48));
  ctx.strokeRect(M(.08), M(.26), M(.84), M(.62));
  return {canvas};
}

export const ROLE_LABEL = {takeoff: '이륙', landing: '착륙', both: '이착륙'};
const FONT = '"Segoe UI", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';

// The same layout turned to another heading (clockwise from north, as the
// server does it): a rigid display transform, no shape is recomputed.
export function rotateLayout(layout, headingDeg) {
  const from = Number(layout.frame?.heading_deg) || 0;
  const heading = ((headingDeg % 360) + 360) % 360;
  const rotation = rotationOf(heading - from);
  const turn = point => rotatePoint(point, rotation);
  const corners = (layout.platform?.corners_m ?? []).map(turn);
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  return {
    ...layout,
    frame: {...layout.frame, heading_deg: heading},
    platform: layout.platform ? {...layout.platform, corners_m: corners,
      ...(Array.isArray(layout.platform.outline_m) ? {
        outline_m: layout.platform.outline_m.map(turn),
        outline_center_m: turn(layout.platform.outline_center_m ?? [0,0]),
      } : {})} : layout.platform,
    name_area: layout.name_area ? {...layout.name_area, center_m: turn(layout.name_area.center_m)} : layout.name_area,
    fatos: (layout.fatos ?? []).map(item => ({...item, center_m: turn(item.center_m)})),
    gates: (layout.gates ?? []).map(item => ({...item, center_m: turn(item.center_m)})),
    chargers: (layout.chargers ?? []).map(item => ({...item, center_m: turn(item.center_m)})),
    nodes: (layout.nodes ?? []).map(item => ({...item, position_m: turn(item.position_m)})),
    edges: (layout.edges ?? []).map(item => ({...item, points_m: item.points_m.map(turn)})),
    // The people side turns with everything else. Its rectangles are given in
    // the design frame, so turning back to a heading of zero puts them back on
    // the axes the painter draws them on.
    barrier: layout.barrier ? {...layout.barrier, runs_m: (layout.barrier.runs_m ?? []).map(run => run.map(turn))} : layout.barrier,
    boarding_points: (layout.boarding_points ?? []).map(item => ({...item, center_m: turn(item.center_m),
      ...(item.lounge ? {lounge: {...item.lounge, center_m: turn(item.lounge.center_m),
        corners_m: (item.lounge.corners_m ?? []).map(turn), door_m: item.lounge.door_m && turn(item.lounge.door_m),
        outside_m: item.lounge.outside_m && turn(item.lounge.outside_m)}} : {})})),
    bounds_m: corners.length ? {min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)]} : layout.bounds_m,
  };
}

// Deterministic speckle so a repaint of the same layout is pixel-identical.
function* noise(seed) {
  let state = seed >>> 0 || 1;
  for (;;) {state = (state * 1664525 + 1013904223) >>> 0; yield state / 4294967296;}
}

// What a painting shows, as a string: the name and every mark the painter
// reads, in the design frame and to five centimetres (a turn and its undoing
// round each point to the millimetre, and no deck is painted finer than a
// twelfth of a metre). A heading is a display transform of the same paint,
// and where the deck stands is not what it looks like, so neither is part of it.
const round = value => Math.round(Number(value) * 20) / 20;
const roundPoints = points => (points ?? []).map(point => Array.isArray(point) ? point.map(round) : round(point));
export function apronSignature(layout, name = '') {
  if (!layout?.platform?.corners_m) return null;
  const design = rotateLayout(layout, 0);
  return JSON.stringify([String(name ?? ''), design.pattern ?? '',
    roundPoints(design.platform?.corners_m), round(design.platform?.corner_radius_m ?? -1),
    roundPoints(design.platform?.outline_m),
    design.name_area ? [roundPoints([design.name_area.center_m]), design.name_area.along, round(design.name_area.length_m), round(design.name_area.height_m)] : null,
    (design.fatos ?? []).map(f => [f.id, f.role, f.marking, roundPoints([f.center_m]), round(f.radius_m), round(f.tlof_radius_m ?? -1)]),
    (design.gates ?? []).map(g => [g.marking, roundPoints([g.center_m]), round(g.radius_m)]),
    (design.edges ?? []).map(e => [roundPoints(e.points_m), round(e.width_m)]),
    round(design.dimensions?.charger_size_m ?? 0), roundPoints((design.chargers ?? []).map(c=>c.center_m)),
    (design.boarding_points ?? []).map(b => [roundPoints([b.center_m]), roundPoints([b.size_m]),
      roundPoints(b.lounge?.corners_m), roundPoints(b.lounge?.door_m), roundPoints(b.lounge?.outside_m),
      round(b.lounge?.door_width_m ?? 0)])]);
}

// Paintings by what they show. Every layer that paints decks shares it: the
// map, the placement preview, the camera lens and the form's thumbnail each
// ask for the same design many times over, and a deck at map resolution is
// 50-70 ms to paint plus a texture upload. Bounded so a long session of
// designs does not keep every canvas it ever drew: a canvas is 9 MB on average
// and 16 at most, all of it in the page's memory, so a handheld page
// (memory_class.js) keeps only the last few.
export const APRON_CACHE_LIMIT = handheld() ? HANDHELD.paintings : 48;
const paintings = new Map();
export function apronKey(layout, name = '', options = {}) {
  const signature = apronSignature(layout, name);
  return signature === null ? null : `${options.maxPixels ?? ''}|${options.maxPixelsPerMetre ?? ''}|${signature}`;
}
// A painting that is kept, or nothing. Asking for it counts as using it.
export function heldApron(key) {
  const hit = paintings.get(key);
  if (hit) {paintings.delete(key); paintings.set(key, hit);}
  return hit ?? null;
}
export function holdApron(key, painted) {
  paintings.delete(key); paintings.set(key, painted);
  while (paintings.size > APRON_CACHE_LIMIT) paintings.delete(paintings.keys().next().value);
  return painted;
}
export function cachedApron(layout, name = '', createCanvas, options = {}) {
  const key = apronKey(layout, name, options);
  if (key === null) return null;
  const hit = heldApron(key);
  if (hit) return hit;
  const painted = paintApron(layout, name ?? '', createCanvas, options);
  return painted ? holdApron(key, painted) : null;
}

// A tile of dots the canvas repeats, where it can: seventy thousand rectangles
// painted one by one were most of a deck's paint time. The tile is drawn with
// the same generator, so the field is as deterministic as it was.
const TILE_PIXELS = 256;
function dotPattern(ctx, createCanvas, random, {perPixels, size = TILE_PIXELS, colours, spread = 1.4}) {
  if (typeof ctx.createPattern !== 'function') return null;
  let tile, tctx;
  try {tile = createCanvas(size, size); tctx = tile.getContext('2d');} catch {return null;}
  if (!tctx) return null;
  const dots = Math.round(size * size / perPixels);
  for (let i = 0; i < dots; i++) {
    const x = random.next().value * size, y = random.next().value * size;
    tctx.fillStyle = colours[random.next().value < .5 ? 0 : 1];
    tctx.fillRect(x, y, 1 + random.next().value * spread, 1 + random.next().value * spread);
  }
  try {return ctx.createPattern(tile, 'repeat');} catch {return null;}
}

// A taxi centreline often approaches the F directly from below. Fit the
// role caption in the same annulus. Exclude the actual strip of each line
// or curved junction passing through the text's height. Keep the F fixed.
function roleOffset(paths,cx,cy,rise,radius,halfWidth,height,lineWidth){
  const room=Math.sqrt(Math.max(0,(radius-.32)**2-(rise+.5*height)**2))-halfWidth;
  if(room<=0)return 0;
  const clear=.28+lineWidth*.5,halfY=height*.52+clear;
  const blocked=[];
  for(const {points_m:points} of paths)for(let j=1;j<points.length;j++){
    const [x,y]=points[j-1],dx=points[j][0]-x,dy=points[j][1]-y;
    if(Math.min(y,y+dy)>cy+halfY||Math.max(y,y+dy)<cy-halfY)continue;
    const a=dy?Math.min(1,Math.max(0,(cy-halfY-y)/dy)):0;
    const b=dy?Math.min(1,Math.max(0,(cy+halfY-y)/dy)):1;
    blocked.push([x-cx+Math.min(dx*a,dx*b)-halfWidth-clear,
                  x-cx+Math.max(dx*a,dx*b)+halfWidth+clear]);
  }
  if(!blocked.some(([a,b])=>a<0&&b>0))return 0;
  let best=Infinity;
  for(const ends of blocked)for(const x of ends){
    if(Math.abs(x)>room||Math.abs(x)>=Math.abs(best))continue;
    if(!blocked.some(([a,b])=>a<x&&x<b))best=x;
  }
  return Number.isFinite(best)?best:0;
}

function fitFont(ctx, text, heightPx, maxWidthPx, weight = 'bold') {
  let size = heightPx;
  ctx.font = `${weight} ${size}px ${FONT}`;
  const width = ctx.measureText?.(text)?.width;
  if (Number.isFinite(width) && width > maxWidthPx && width > 0) {
    size = Math.max(4, size * maxWidthPx / width);
    ctx.font = `${weight} ${size}px ${FONT}`;
  }
  return size;
}

// Returns {canvas, pixelsPerMetre, width_m, depth_m, origin_m}. `createCanvas(width, height)`
// supplies the drawing surface so the painter runs anywhere a 2D context exists.
// How far the boarding path runs from a lounge's door toward its stand: up to a step before the stand circle, and never
// onto a lane. At least the mat in front of the door.
const BOARDING_MAT_M = 2.4, BOARDING_PATH_M = 9;
export function boardingPathM(design, door, [ux, uy]) {
  let far = BOARDING_PATH_M;
  for (const {center_m: [x, y], radius_m} of [...(design.gates ?? []), ...(design.fatos ?? [])]) {
    const along = (x - door[0]) * ux + (y - door[1]) * uy, aside = Math.abs((x - door[0]) * uy - (y - door[1]) * ux), reach = radius_m + .45;
    if (along > 0 && aside < reach) far = Math.min(far, along - Math.sqrt(reach * reach - aside * aside));
  }
  for (const {points_m, width_m} of design.edges ?? []) for (let i = 1; i < points_m.length; i++) {
    for (let at = BOARDING_MAT_M; at < far; at += .25) {
      if (segmentGap([door[0] + ux * at, door[1] + uy * at], points_m[i - 1], points_m[i]) < width_m / 2 + 1.2) {far = at; break;}
    }
  }
  return Math.max(BOARDING_MAT_M, far);
}
function segmentGap(p, a, b) {
  const x = b[0] - a[0], y = b[1] - a[1], n = x * x + y * y, t = n ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / n)) : 0;
  return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y);
}

export function paintApron(layout, name, createCanvas, {maxPixels = 2048, maxPixelsPerMetre = 12} = {}) {
  const design = rotateLayout(layout, 0);
  const corners = design.platform?.corners_m ?? [];
  if (corners.length < 3) return null;
  // A radial deck's corners_m is a north-aligned *bounding square* in world
  // metres. Rotating it back to the design frame makes a larger diamond; the
  // actual slab and its UVs use outline_m instead. Painting on the diamond
  // shrinks every GATE and boarding pad toward the centre, away from the 3D
  // charger and shelter at their correct layout coordinates.
  const paintFrame = design.platform?.outline_m?.length >= 3 ? design.platform.outline_m : corners;
  const xs = paintFrame.map(c => c[0]), ys = paintFrame.map(c => c[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const width = maxX - minX, depth = maxY - minY;
  const ppm = Math.min(Math.max(1, maxPixelsPerMetre), maxPixels / Math.max(width, depth));
  const canvas = createCanvas(Math.max(1, Math.ceil(width * ppm)), Math.max(1, Math.ceil(depth * ppm)));
  const ctx = canvas.getContext('2d');
  const X = x => (x - minX) * ppm, Y = y => (maxY - y) * ppm, M = m => m * ppm;
  const circle = (cx, cy, r) => {ctx.beginPath(); ctx.arc(X(cx), Y(cy), M(r), 0, Math.PI * 2); ctx.closePath();};
  const text = (label, cx, cy, heightM, color, {maxWidthM = width, weight = 'bold', angle = 0} = {}) => {
    ctx.save();
    ctx.translate(X(cx), Y(cy));
    if (angle) ctx.rotate(angle);
    fitFont(ctx, label, M(heightM), M(maxWidthM), weight);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = color;
    ctx.fillText(label, 0, 0);
    ctx.restore();
  };

  // Deck: concrete with speckle and panel joints.
  ctx.fillStyle = PAINT.deck; ctx.fillRect(0, 0, canvas.width, canvas.height);
  const random = noise(Math.round(width * 1000 + depth));
  const speckle = dotPattern(ctx, createCanvas, random, {perPixels: 14, colours: [PAINT.speckleDark, PAINT.speckleLight]});
  if (speckle) {ctx.fillStyle = speckle; ctx.fillRect(0, 0, canvas.width, canvas.height);}
  else {
    const dots = Math.min(70000, Math.round(canvas.width * canvas.height / 14));
    for (let i = 0; i < dots; i++) {
      const x = random.next().value * canvas.width, y = random.next().value * canvas.height, dark = random.next().value < .5;
      ctx.fillStyle = dark ? PAINT.speckleDark : PAINT.speckleLight;
      ctx.fillRect(x, y, 1+random.next().value*1.4, 1+random.next().value*1.4);
    }
  }
  // Slabs poured on different days are different greys, and it is that, far
  // more than any grain, that makes a deck read as concrete from the air.
  for(let x=minX;x<maxX;x+=7.5)for(let y=minY;y<maxY;y+=7.5){
    ctx.fillStyle=`rgba(${random.next().value>.5?'245,237,220':'40,43,40'},${.02+random.next().value*.07})`;
    ctx.fillRect(X(x)+1,Y(Math.min(y+7.5,maxY))+1,M(Math.min(7.5,maxX-x))-2,M(Math.min(7.5,maxY-y))-2);
  }
  // One long change of tone across the whole deck: a surface this size is
  // never one grey from end to end.
  const sweep=ctx.createLinearGradient?.(0,0,canvas.width,canvas.height);
  if(sweep){
    sweep.addColorStop(0,'rgba(250,246,236,0.07)');sweep.addColorStop(.55,'rgba(250,246,236,0)');
    sweep.addColorStop(1,'rgba(30,34,36,0.07)');
    ctx.fillStyle=sweep;ctx.fillRect(0,0,canvas.width,canvas.height);
  }
  // Stains: where water stood and where something leaked. Soft, because each
  // is three faint discs inside one another rather than one with an edge.
  const blot=(cx,cy,radius,colour)=>{
    ctx.fillStyle=colour;
    for(const share of [1,.68,.38]){circle(cx,cy,radius*share);ctx.fill();}
  };
  const stains=Math.min(70,Math.round(width*depth/260));
  for(let index=0;index<stains;index++){
    const cx=minX+random.next().value*width,cy=minY+random.next().value*depth;
    blot(cx,cy,1.2+random.next().value*4.2,random.next().value<.72?PAINT.stain:PAINT.bleach);
  }
  ctx.strokeStyle = PAINT.joint; ctx.lineWidth = Math.max(1, M(.06));
  const pitch = 7.5;
  for (let x = minX + pitch; x < maxX; x += pitch) {ctx.beginPath(); ctx.moveTo(X(x), 0); ctx.lineTo(X(x), canvas.height); ctx.stroke();}
  for (let y = minY + pitch; y < maxY; y += pitch) {ctx.beginPath(); ctx.moveTo(0, Y(y)); ctx.lineTo(canvas.width, Y(y)); ctx.stroke();}

  // Taxi lanes: asphalt first so crossings merge, then one centreline each.
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash([]);
  // The edge of the laid asphalt first: a dark line of binder and shadow where
  // it meets the concrete. Every lane's edge goes down before any lane, so a
  // crossing is one surface and not four outlined ones.
  for (const edge of design.edges ?? []) {
    ctx.beginPath();
    edge.points_m.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.strokeStyle = PAINT.kerb; ctx.lineWidth = M(edge.width_m + .5); ctx.stroke();
  }
  for (const edge of design.edges ?? []) {
    ctx.beginPath();
    edge.points_m.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.strokeStyle = PAINT.asphalt; ctx.lineWidth = M(edge.width_m); ctx.stroke();
  }
  // Traffic polishes the middle of a lane paler than its edges. One stroke for
  // all the lanes of a width, for the reason the aggregate below is one.
  const lanes=new Map();
  for (const edge of design.edges ?? []) {
    if (!lanes.has(edge.width_m)) lanes.set(edge.width_m,[]);
    lanes.get(edge.width_m).push(edge.points_m);
  }
  for (const [laneWidth,paths] of lanes) for (const share of [.72,.44]) {
    ctx.beginPath();
    for (const points of paths) points.forEach(([x,y],i)=>i?ctx.lineTo(X(x),Y(y)):ctx.moveTo(X(x),Y(y)));
    ctx.strokeStyle=PAINT.worn;ctx.lineWidth=M(laneWidth*share);ctx.stroke();
  }
  // Asphalt aggregate and wheel-polished bands, clipped mathematically to each lane.
  // The aggregate is a tiled pattern stroked along the lane where the canvas can
  // tile; otherwise the dots are placed one by one as before.
  const grain = dotPattern(ctx, createCanvas, random, {perPixels: Math.max(18, ppm * 2),
    colours: ['rgba(4,10,13,.028)', 'rgba(204,205,193,.022)'], spread: 1});
  if (grain) {
    // All pieces of a junction with the same width share a single stroke.
    // Stroking translucent grain once per edge multiplied it at crossings,
    // producing the dark speckled star visible in the pilot close-up.
    const widths=new Map();
    for (const edge of design.edges ?? []) {
      const width=Math.max(.2,edge.width_m-.2);
      if (!widths.has(width)) widths.set(width,[]);
      widths.get(width).push(edge.points_m);
    }
    for (const [width,paths] of widths) {
      ctx.beginPath();
      for (const points of paths) points.forEach(([x,y],i)=>i?ctx.lineTo(X(x),Y(y)):ctx.moveTo(X(x),Y(y)));
      ctx.strokeStyle=grain;ctx.lineWidth=M(width);ctx.stroke();
    }
  }
  const grainBudget = 80000 / Math.max(1, (design.edges??[]).reduce((n,e)=>n+Math.max(0,e.points_m.length-1),0));
  for(const edge of design.edges??[])for(let k=1;k<edge.points_m.length;k++){
    const a=edge.points_m[k-1],b=edge.points_m[k],dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);if(length<.01)continue;
    const count=grain?0:Math.min(grainBudget,Math.ceil(length*edge.width_m*ppm));
    for(let n=0;n<count;n++){const t=random.next().value,o=(random.next().value-.5)*(edge.width_m-.2),x=a[0]+dx*t-dy/length*o,y=a[1]+dy*t+dx/length*o;
      ctx.fillStyle=random.next().value>.45?'rgba(204,205,193,.022)':'rgba(4,10,13,.028)';ctx.fillRect(X(x),Y(y),1+random.next().value,1+random.next().value);
    }
    for(const offset of [-edge.width_m*.22,edge.width_m*.22]){ctx.beginPath();ctx.moveTo(X(a[0]-dy/length*offset),Y(a[1]+dx/length*offset));ctx.lineTo(X(b[0]-dy/length*offset),Y(b[1]+dx/length*offset));ctx.strokeStyle='rgba(8,12,15,.055)';ctx.lineWidth=M(.75);ctx.stroke();}
  }
  const displayTaxi = taxiDisplay(design);
  const taxiMarks=[...displayTaxi.lines,...displayTaxi.turns];
  const centrelineWidth = M(design.pattern === 'radial' ? .42 : .3);
  for (const edge of displayTaxi.lines) {
    ctx.beginPath();
    edge.points_m.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.strokeStyle = PAINT.centreline; ctx.lineWidth = centrelineWidth; ctx.stroke();
  }
  for (const turn of displayTaxi.turns) {
    ctx.beginPath();
    turn.points_m.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.strokeStyle = PAINT.centreline; ctx.lineWidth = centrelineWidth; ctx.stroke();
  }

  // Where people come out, painted before the stands so a stand marking that
  // reaches it still reads on top: a small marked pad under each shelter, so
  // the place people appear at is part of the stand rather than a box dropped
  // on spare concrete.
  for (const point of design.boarding_points ?? []) {
    const corners = point.lounge?.corners_m;
    if (corners?.length === 4) {
      // A lounge stands on a pad of its own shape, a little larger, with a strip out from its door to the stand.
      const mx = corners.reduce((sum, c) => sum + c[0], 0) / 4, my = corners.reduce((sum, c) => sum + c[1], 0) / 4;
      const out = corners.map(c => {const d = Math.hypot(c[0] - mx, c[1] - my) || 1; return [c[0] + (c[0] - mx) / d * 1.1, c[1] + (c[1] - my) / d * 1.1];});
      ctx.fillStyle = PAINT.boarding; ctx.strokeStyle = PAINT.boardingEdge; ctx.lineWidth = M(.24); ctx.setLineDash([]);
      ctx.beginPath(); out.forEach((c, i) => (i ? ctx.lineTo(X(c[0]), Y(c[1])) : ctx.moveTo(X(c[0]), Y(c[1])))); ctx.closePath();
      ctx.fill(); ctx.stroke();
      const door = point.lounge.door_m, outside = point.lounge.outside_m;
      if (door && outside) {
        const ux = (outside[0] - door[0]) * 2, uy = (outside[1] - door[1]) * 2, w = (Number(point.lounge.door_width_m) || 1.8) / 2 + .3;
        // The boarding path: from the door to the edge of the stand, where people wait to be waved on.
        const far = boardingPathM(design, door, [ux, uy]);
        const strip = [[door[0] - uy * w, door[1] + ux * w], [door[0] + uy * w, door[1] - ux * w],
          [door[0] + uy * w + ux * far, door[1] - ux * w + uy * far], [door[0] - uy * w + ux * far, door[1] + ux * w + uy * far]];
        ctx.beginPath(); strip.forEach((c, i) => (i ? ctx.lineTo(X(c[0]), Y(c[1])) : ctx.moveTo(X(c[0]), Y(c[1])))); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.beginPath();
        for (const at of [far - .75, far - 1.35]) if (at > 1.2) {
          ctx.moveTo(X(door[0] - uy * w * .78 + ux * at), Y(door[1] + ux * w * .78 + uy * at));
          ctx.lineTo(X(door[0] + uy * w * .78 + ux * at), Y(door[1] - ux * w * .78 + uy * at));
        }
        ctx.stroke();
      }
      continue;
    }
    const [cx, cy] = point.center_m, [sx, sy] = point.size_m;
    const pad = [sx + 1.6, sy + 1.6];
    ctx.fillStyle = PAINT.boarding;
    ctx.fillRect(X(cx - pad[0] / 2), Y(cy + pad[1] / 2), M(pad[0]), M(pad[1]));
    ctx.strokeStyle = PAINT.boardingEdge; ctx.lineWidth = M(.24); ctx.setLineDash([]);
    ctx.strokeRect(X(cx - pad[0] / 2), Y(cy + pad[1] / 2), M(pad[0]), M(pad[1]));
  }

  // What stands on the deck keeps the light off the deck beside it. The sun
  // moves and this paint does not, so it is the shade a thing has on every
  // side -- three faint steps out from its foot -- and not a cast shadow.
  const footing=(cx,cy,sx,sy)=>{
    ctx.fillStyle=PAINT.contact;
    for(const out of [1.1,.65,.28])ctx.fillRect(X(cx-sx/2-out),Y(cy+sy/2+out),M(sx+2*out),M(sy+2*out));
  };
  const cabinet=Number(design.dimensions?.charger_size_m)||0;
  // The floor kept clear round a charging station: a yellow frame, hatched outside the station's own foot.
  if(cabinet>0){
    const half=cabinet/2+.35;
    ctx.strokeStyle=PAINT.stand;ctx.setLineDash([]);
    for(const {center_m:[cx,cy]} of design.chargers??[]){
      ctx.beginPath();
      for(let k=-half*2+.45;k<half*2;k+=.55){
        // One 45 degree line across the square, from where it enters to where it leaves.
        const x0=Math.max(-half,k-half),x1=Math.min(half,k+half);
        ctx.moveTo(X(cx+x0),Y(cy+k-x0));ctx.lineTo(X(cx+x1),Y(cy+k-x1));
      }
      ctx.lineWidth=M(.09);ctx.stroke();
      ctx.lineWidth=M(.12);ctx.strokeRect(X(cx-half),Y(cy+half),M(2*half),M(2*half));
    }
  }
  if(cabinet>0)for(const charger of design.chargers??[])footing(charger.center_m[0],charger.center_m[1],cabinet,cabinet);
  for(const point of design.boarding_points??[]){
    const ring=point.lounge?.corners_m;
    if(ring?.length!==4){
      footing(point.center_m[0],point.center_m[1],point.size_m[0],point.size_m[1]);
      continue;
    }
    // The lift core alone covers only one end of a lounge. Trace the
    // rotated sill itself, including on radial decks.
    const [cx,cy]=ring.reduce(([x,y],[a,b])=>[x+a/4,y+b/4],[0,0]);
    ctx.fillStyle=PAINT.contact;
    for(const out of [.67,.34,.16]){
      ctx.beginPath();
      ring.forEach(([x,y],index)=>{
        const scale=out/(Math.hypot(x-cx,y-cy)||1);
        const px=X(x+(x-cx)*scale),py=Y(y+(y-cy)*scale);
        if(index)ctx.lineTo(px,py);else ctx.moveTo(px,py);
      });
      ctx.closePath();ctx.fill();
    }
  }

  // Stands: the yellow stand circle, its centre point and number.
  for (const gate of design.gates ?? []) {
    const [cx, cy] = gate.center_m, r = gate.radius_m;
    // Where the aircraft actually stands: tyre scrub and the drips under it.
    blot(cx,cy,r*.21,PAINT.rubber);
    for(let mark=0;mark<3;mark++){
      const angle=random.next().value*Math.PI*2,reach=r*(.15+random.next().value*.35);
      blot(cx+Math.cos(angle)*reach,cy+Math.sin(angle)*reach,.18+random.next().value*.41,PAINT.rubber);
    }
    circle(cx, cy, r); ctx.strokeStyle = PAINT.stand; ctx.lineWidth = M(.25); ctx.setLineDash([]); ctx.stroke();
    circle(cx, cy, .3); ctx.fillStyle = PAINT.stand; ctx.fill();
    text(gate.marking, cx, cy + r * .45, Math.max(1.6, r * .32), PAINT.stand, {maxWidthM: r * 1.4});
  }

  // FATOs: role tint, dashed FATO perimeter, solid TLOF, the letter and the role.
  for (const fato of design.fatos ?? []) {
    const [cx, cy] = fato.center_m, r = fato.radius_m, tlof = fato.tlof_radius_m || r * .55;
    circle(cx, cy, r); ctx.fillStyle = PAINT.fatoTint[fato.role] ?? PAINT.fatoTint.both; ctx.fill();
    // The painted touchdown surface is continuous across the end of a
    // taxiway. Keep the centreline outside the solid ring and the original
    // letter, role and design coordinates above this coating.
    circle(cx,cy,tlof);
    ctx.fillStyle=PAINT.touchdown[fato.role]??PAINT.touchdown.both;
    ctx.fill();
    if(speckle){ctx.fillStyle=speckle;ctx.fill();}
    const usable=Math.max(.02,tlof-.14);
    // Cast panel joints stop at the circular seal. No clipped canvas state
    // needs to survive the worker/fallback split.
    ctx.beginPath();
    for(let offset=.85;offset<usable;offset+=1.7){
      const span=Math.sqrt(usable*usable-offset*offset);
      for(const q of [-offset,offset]){
        ctx.moveTo(X(cx+q),Y(cy-span));ctx.lineTo(X(cx+q),Y(cy+span));
        ctx.moveTo(X(cx-span),Y(cy+q));ctx.lineTo(X(cx+span),Y(cy+q));
      }
    }
    ctx.strokeStyle=PAINT.seal;ctx.lineWidth=Math.max(.65,M(.028));ctx.stroke();
    circle(cx,cy,usable);ctx.lineWidth=Math.max(1,M(.072));ctx.stroke();
    // A few asymmetric, broken scuffs, typically narrower than the wheel.
    // Local seeds keep adjacent sites and camera resolutions independent.
    const scrub=noise(317+Math.round(97*cx+43*cy));
    for(let mark=0;mark<18;mark++){
      const angle=scrub.next().value*Math.PI*2;
      const radius=tlof*(.21+.56*scrub.next().value);
      const length=.03+.36*scrub.next().value;
      const width=.026+.065*scrub.next().value;
      const x=X(cx+.27*(scrub.next().value-.5)),y=Y(cy+.22*(scrub.next().value-.5));
      for(const offset of [0,.54]){
        ctx.beginPath();ctx.arc(x,y,M(radius+width*offset),angle,angle+length);
        ctx.strokeStyle=PAINT.rubber;ctx.lineWidth=Math.max(.45,M(width*(1-offset)));ctx.stroke();
      }
    }
    for(let mark=0;mark<7;mark++){
      const angle=random.next().value*Math.PI*2,reach=tlof*random.next().value*.64;
      blot(cx+Math.cos(angle)*reach,cy+Math.sin(angle)*reach,.065+random.next().value*.23,PAINT.rubber);
    }
    circle(cx, cy, r); ctx.strokeStyle = PAINT.white; ctx.lineWidth = M(.3); ctx.setLineDash([M(1.5), M(1.5)]); ctx.stroke();
    ctx.setLineDash([]);
    circle(cx, cy, tlof); ctx.strokeStyle = PAINT.white; ctx.lineWidth = M(.3); ctx.stroke();
    text(fato.marking ?? 'F', cx, cy + tlof * .08, Math.max(2.5, tlof * .95), PAINT.white, {maxWidthM: tlof * 1.6});
    const label=`${fato.id} ${ROLE_LABEL[fato.role] ?? fato.role}`,rise=tlof+1.2;
    const height=Math.max(.9,r*.11);
    ctx.save();
    const size=fitFont(ctx,label,M(height),M(r*1.8),'600');
    const half=(ctx.measureText?.(label)?.width??size*label.length*.78)/ppm*.5;
    ctx.restore();
    const dx=roleOffset(taxiMarks,cx,cy-rise,rise,r,half,height,centrelineWidth/ppm);
    text(label,cx+dx,cy-rise,height,PAINT.white,{maxWidthM:r*1.8,weight:'600'});
  }

  // A round apron cannot carry rectangular edge drains out in the air.
  if (!design.platform?.outline_m) for(const x of [minX+.7,maxX-.7])for(let y=minY+3;y<maxY-3;y+=5){
    ctx.fillStyle='#484e4c';ctx.fillRect(X(x)-M(.18),Y(y),M(.36),M(1.4));
    ctx.fillStyle='#93978f';for(let j=0;j<7;j++)ctx.fillRect(X(x)-M(.16),Y(y)+M(j*.2),M(.32),Math.max(.5,M(.05)));
  }
  // Deck perimeter line, following the rounded corners the building is built with.
  const edge = design.platform?.outline_m?.length >= 3 ? design.platform.outline_m
    : roundedOutline(corners, Math.max(0, cornerRadius(width, depth, design.platform?.corner_radius_m) - .4));
  const walkEdge = () => {
    ctx.beginPath();
    edge.forEach(([x, y], index) => (index ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    if (edge.length) ctx.lineTo(X(edge[0][0]), Y(edge[0][1]));
  };
  // Dirt gathers along the edge, where the water runs off and nothing drives:
  // two wide faint strokes centred on the line, so the half on the deck fades in.
  ctx.setLineDash([]); ctx.strokeStyle = PAINT.grime;
  for (const reach of [5, 2.4]) {walkEdge(); ctx.lineWidth = M(reach); ctx.stroke();}
  ctx.strokeStyle = PAINT.edge; ctx.lineWidth = Math.max(1, M(.15));
  walkEdge();
  ctx.stroke();

  // The name on the reserved empty strip, as aprons carry the airport's name.
  const area = design.name_area;
  if (area && name && !design.platform?.outline_m) {
    const [cx, cy] = area.center_m;
    text(name, cx, cy, area.height_m * .8, PAINT.name, {maxWidthM: area.length_m * .92, angle: area.along === 'y' ? -Math.PI / 2 : 0});
  }
  return {canvas, pixelsPerMetre: ppm, width_m: width, depth_m: depth, origin_m: [minX, minY]};
}
