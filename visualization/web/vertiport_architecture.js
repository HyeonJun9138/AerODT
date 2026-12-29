import {facadePlan, outlineSpans, rotationOf, spanLength} from './vertiport_shell.js';

const PALETTES = {
  terminal: {wall:'#bdc2c0', panel:'#aab2b2', stone:'#ded9ce', frame:'#68787c',
    glass:['#92b2b7','#57777e','#31474f'], core:'#655c54', crown:'#dadfdf', accent:'#ad715a', foundation:'#7c8588'},
  civic: {wall:'#b9a895', panel:'#aa9684', stone:'#d5c7b1', frame:'#6b655a',
    glass:['#aebeb9','#677d76','#364d49'], core:'#765e4d', crown:'#ded5c3', accent:'#a27e5a', foundation:'#8d8478'},
  pavilion: {wall:'#b6b5a5', panel:'#a4a79b', stone:'#d5c9b2', frame:'#59655d',
    glass:['#a5bcb8','#58746d','#334944'], core:'#726351', crown:'#d3d9d4', accent:'#956b46', foundation:'#7a7c70'},
  operations: {wall:'#a5aaae', panel:'#909ca2', stone:'#c2c9ca', frame:'#57666f',
    glass:['#9cb2bf','#536c7a','#2d424f'], core:'#515960', crown:'#cbd3d9', accent:'#987442', foundation:'#687780'},
};

export function buildingProfile(layout, shell) {
  const height = Number(layout.platform?.height_m) || 0;
  if (shell.curved) return 'civic';
  if (height < 11) return 'pavilion';
  if (Math.min(shell.width_m, shell.depth_m) < 85 || (height < 16 && (layout.gates?.length ?? 0) <= 6)) {
    return 'operations';
  }
  return 'terminal';
}

function winding(points) {
  return points.reduce((sum, [x,y], index) => {
    const [nextX,nextY] = points[(index + 1) % points.length];
    return sum + x*nextY - y*nextX;
  }, 0);
}

// The wall entities and the atlas for the moving preview share one walk around
// the shell. This follows the same counter-clockwise order as shellMesh.
export function elevationSpans(shell, heading) {
  const order = Array.from(shell.points.keys());
  if (winding(shell.points) < 0) order.reverse();
  const points = order.map(index => shell.points[index]);
  const {sin,cos} = rotationOf(heading);
  return outlineSpans(points, {corners:shell.curved ? 0 : 4}).map(({kind,indices}) => {
    const path = indices.map(index => points[index]);
    const [x,y] = path[0], [endX,endY] = path.at(-1);
    const east = endX-x, north = endY-y;
    const front = east*cos - north*sin;
    const cross = east*sin + north*cos;
    const face = shell.curved ? 'ring' : (Math.abs(front) >= Math.abs(cross)
      ? (front > 0 ? 'entry' : 'rear') : (cross > 0 ? 'side' : 'return'));
    return {indices:indices.map(index => order[index]), kind, face, length:spanLength(path)};
  });
}

// Fractions of one elevation. Long window groups are interrupted by solid
// cores and service bays. Their positions and proportions follow the facade's
// use and orientation instead of repeating the same tile around every wall.
function glazingRanges(profile, face) {
  if (face === 'ring') return [[.02,.20],[.235,.43],[.47,.65],[.705,.89],[.925,.98]];
  if (face === 'entry') {
    if (profile === 'pavilion') return [[.10,.32],[.39,.76]];
    if (profile === 'operations') return [[.09,.25],[.44,.72]];
    return [[.045,.34],[.38,.64],[.73,.91]];
  }
  if (face === 'rear') return profile === 'terminal' ? [[.10,.30],[.48,.78]] : [[.14,.30],[.61,.80]];
  return face === 'side' ? [[.095,.47],[.56,.86]] : [[.085,.28],[.36,.65],[.74,.94]];
}

// The same wall is the same wall every time it is painted: which panel is a
// shade paler and which blind is half down come from the wall's own size.
function* noise(seed) {
  let state = seed >>> 0 || 1;
  for (;;) {state = (state * 1664525 + 1013904223) >>> 0; yield state / 4294967296;}
}

// One cladding panel, by character: a terminal's metal cassettes are narrower
// than a civic building's stone.
const PANEL_M = {terminal: 1.3, civic: 1.6, pavilion: 1.1, operations: 1.2};
// How much of the picture's opacity glazing gives up. The renderer reads what
// is left as "this is glass" and mirrors the sky in it (vertiport_materials.js);
// drawn through a plain image material the wall is opaque either way.
const GLAZE = 'rgba(0,0,0,0.5)';
const SHADE = [18, 24, 26];

// What stands out from the clad wall, by the building's relief: how far the shelf of every floor and the upright blades
// reach, how many panes there are from one blade to the next, and half a blade's width. The modelled parts
// (vertiport_massing.js) and the shade they cast in the wall's own shader are both laid out from this.
export const RELIEF = {
  fins: {shelf: .30, blade: .64, every: 1, half: .07},
  frame: {shelf: .50, blade: .58, every: 3, half: .30},
  ledges: {shelf: .95, blade: 0, every: 2, half: 0},
  garage: {shelf: .42, blade: .42, every: 2, half: .10},
  plain: {shelf: 0, blade: 0, every: 1, half: 0},
};
const BAY_METRES = {terminal:2.6, civic:3.1, pavilion:2.0, operations:2.35};
// The lines the panes, the blades and the panels of one elevation all keep to.
export const wallLines = (profile, span) => Math.max(1, Math.round(span.length / BAY_METRES[profile]));

// What the wall's shader has to know (LitImageMaterialProperty): the elevation's size and floors, its relief, and the
// deck that stands `over` metres out, `up` metres above its head.
export function wallMeasures(profile, relief, span, heightM, {over = 0, up = 0} = {}) {
  const plan = facadePlan(heightM), pitch = span.length / wallLines(profile, span), {shelf, blade, every, half} = RELIEF[relief] ?? RELIEF.plain;
  const floor = plan.storeys ? plan.band_m / plan.storeys : plan.height_m, flat = span.kind !== 'corner';
  return {rooms:[span.length, plan.height_m, plan.plinth_m, floor], relief:[plan.storeys ? shelf : 0, plan.storeys && flat ? blade : 0, pitch * every, half],
    eave:[over, up, pitch, 0]};
}

// Where the panes of one elevation are: for each storey its sill and head in metres above the foot of the wall, for each
// group of windows its two ends as fractions of the wall and the number of panes between them. The painter draws them
// and vertiport_massing.js sets frames on them, so the two never drift apart.
export function windowGrid(profile, span, heightM) {
  const {height_m:height, band_m:wall, plinth_m:plinth, coping_m:coping, storeys} = facadePlan(heightM);
  if (!storeys || heightM < 4.8 || span.kind === 'corner') return {storeys:[], groups:[]};
  const lines = wallLines(profile, span), floorHeight = wall / storeys;
  return {
    groups: glazingRanges(profile, span.face).map(([left,right]) => {
      const first = Math.round(left*lines), last = Math.min(lines, Math.max(first+1, Math.round(right*lines)));
      return {left:first/lines, right:last/lines, bays:last-first};
    }),
    storeys: Array.from({length:storeys}, (_, floor) => {
      const level = plinth + floor * floorHeight, high = level + floorHeight;
      const lounge = (span.face === 'entry' || span.face === 'ring') && floor === storeys-1;
      const bottom = level + Math.min(.62,floorHeight * (lounge ? .12 : .20));
      const top = Math.min(high-.42,bottom + floorHeight*(lounge ? .72 : profile === 'operations' ? .56 : .66));
      return {level, high, lounge, bottom, top};
    }),
  };
}

function elevationTexture(palette, profile, span, heightM, createCanvas) {
  const {height_m:height, band_m:wall, plinth_m:plinth, coping_m:coping, storeys} = facadePlan(heightM);
  // A long circular wall used to reduce a whole storey to a handful of
  // rows. Budget the two axes separately so the ceiling and sill survive.
  const widthPx = Math.ceil(Math.min(span.face === 'ring' ? 4096 : 1536, span.length * 12));
  const heightPx = Math.ceil(Math.min(1024, height * 12, 1048576 / Math.max(1, widthPx)));
  const canvas = createCanvas(Math.max(1, widthPx), Math.max(2, heightPx));
  const ctx = canvas.getContext('2d');
  const width = canvas.width, scale = canvas.height / height;
  const random = noise(Math.round(span.length * 977 + heightM * 131) + span.face.length * 7 + (span.kind === 'corner' ? 3 : 0));
  const chance = () => random.next().value;
  const fill = (left, right, base, top, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(left*width, (height-top)*scale, (right-left)*width, Math.max(1, (top-base)*scale));
  };
  // Shade that deepens towards one edge of a band: `upper` at its top,
  // `lower` at its foot. Where a canvas cannot grade, the band takes the mean.
  const shade = (base, top, upper, lower) => {
    if (!(top > base)) return;
    const grade = ctx.createLinearGradient?.(0, (height-top)*scale, 0, (height-base)*scale);
    grade?.addColorStop(0, `rgba(${SHADE},${upper})`);
    grade?.addColorStop(1, `rgba(${SHADE},${lower})`);
    fill(0, 1, base, top, grade ?? `rgba(${SHADE},${(upper + lower) / 2})`);
  };
  // What every wall gets last: the shade of whatever oversails it at the top,
  // and the grime of the pavement at its foot. Without them a wall is evenly
  // lit from parapet to ground, which nothing standing outdoors is.
  const weather = () => {
    const body = height - coping - plinth;
    shade(height - coping - Math.min(1.9, body * .42), height - coping, .30, 0);
    shade(plinth, plinth + Math.min(1.1, body * .25), 0, .13);
    return canvas;
  };
  // The cladding: panels with an open joint between them, and no two quite
  // the same shade, because no two were made on the same day.
  const clad = (left, right, base, top) => {
    const panels = Math.max(1, Math.round((right - left) * span.length / PANEL_M[profile]));
    const joint = Math.max(.03 / span.length, .7 / width), pitch = (right - left) / panels;
    for (let index = 0; index < panels; index++) {
      const at = left + index * pitch, tone = chance();
      if (tone < .3) fill(at, at + pitch, base, top, 'rgba(255,255,255,.05)');
      else if (tone > .7) fill(at, at + pitch, base, top, `rgba(${SHADE},.045)`);
      if (index) fill(at, at + joint, base, top, `rgba(${SHADE},.17)`);
    }
  };

  fill(0,1,0,height,palette.wall);
  clad(0, 1, plinth, height - coping);
  fill(0,1,0,plinth,palette.foundation);
  fill(0,1,height-coping,height,palette.crown);
  fill(0,1,height-coping-.12,height-coping,palette.frame);
  if (!storeys || heightM < 4.8) return weather();
  if (span.kind === 'corner') {
    for (let floor=1; floor<storeys; floor++) {
      const level = plinth + floor*wall/storeys;
      fill(0,1,level-.10,level,palette.panel);
      fill(0,1,level-.26,level-.10,`rgba(${SHADE},.10)`);
    }
    return weather();
  }

  const entry = span.face === 'entry';
  const ranges = glazingRanges(profile, span.face);
  const grid = windowGrid(profile, span, heightM), bands = grid.groups;
  const shadow = 'rgba(25,34,35,.24)';
  const reveal = 'rgba(25,34,35,.14)';

  for (const {left,right} of bands) {
    fill(Math.max(.014,left-.012),Math.min(.986,right+.012),plinth,height-coping,palette.panel);
  }
  for (let floor=0; floor<storeys; floor++) {
    const {high, lounge, bottom, top} = grid.storeys[floor];
    fill(0,1,high-.16,high-.06,palette.stone);
    // The floor band stands a little proud: a line of shade under it.
    fill(0,1,high-.36,high-.16,`rgba(${SHADE},.09)`);
    for (const {left,right,bays} of bands) {
      fill(left,right,bottom-.12,top+.15,palette.frame);
      const gradient = ctx.createLinearGradient?.(0,(height-top)*scale,0,(height-bottom)*scale);
      palette.glass.forEach((color,index) => gradient?.addColorStop(index/2,color));
      fill(left,right,bottom,top,gradient ?? palette.glass[1]);
      const pitch = (right-left)/bays;
      // No two panes are the same glass: a room behind one is dark, the next
      // has its lights on, and the tint of a pane is never quite its neighbour's.
      for (let bay=0; bay<bays; bay++) {
        const tone = chance();
        if (tone < .26) fill(left+bay*pitch,left+(bay+1)*pitch,bottom,top,'rgba(6,14,18,.17)');
        else if (tone > .8) fill(left+bay*pitch,left+(bay+1)*pitch,bottom,top,'rgba(214,232,236,.11)');
      }
      // Everything painted so far in this band is glass; what goes on after
      // it -- blinds, frames, shade -- is not, or is less so.
      ctx.globalCompositeOperation = 'destination-out';
      fill(left,right,bottom,top,GLAZE);
      ctx.globalCompositeOperation = 'source-over';
      if (!lounge) for (let bay=0; bay<bays; bay++) {
        if (chance() >= .17) continue;
        const drop = (top-bottom) * (.22 + chance()*.5), pad = pitch*.07;
        fill(left+bay*pitch+pad,left+(bay+1)*pitch-pad,top-drop,top,'rgba(224,226,217,.62)');
      }
      const mullion = Math.min(pitch*.13,Math.max(.07/span.length,.75/width));
      for (let bay=1; bay<bays; bay++) {
        const at = left + bay*pitch;
        fill(at,at+mullion,bottom,top,bay%3 === 0 ? palette.frame : shadow);
      }
      fill(left,right,top-.14,top,shadow);
      // The wall turns in towards the glass at every end of a group: the dark of that corner.
      for (const [a,b] of [[left-.22/span.length,left],[right,right+.22/span.length]]) fill(a,b,bottom-.12,top+.15,reveal);
      fill(left,right,bottom-.14,bottom,palette.stone);
      if (lounge) fill(left,right,bottom+.12,bottom+.22,palette.glass[2]);
    }
  }

  // Service risers are solid masonry/metal, with louvres collected into one
  // equipment zone. The colour accent appears at the lobby and core, once.
  const core = span.face === 'ring' ? [.657,.69] : entry
    ? [ranges.at(-1)[1]+.012,.97] : [ranges[0][1]+.012,ranges[1][0]-.012];
  if (core[1]-core[0] > .02) {
    fill(...core,plinth,height-coping,palette.core);
    const trim = Math.min((core[1]-core[0])*.24,1.3/span.length);
    fill(core[0],core[0]+trim,plinth,height-coping,palette.accent);
    const louvreBottom = height-coping-Math.min(1.5,wall*.25);
    for (let line=0;line<4;line++) {
      const z = louvreBottom+line*.19;
      fill(core[0]+trim,core[1],z,z+.07,reveal);
    }
  }
  return weather();
}

export function paintElevations(layout, shell, height, createCanvas) {
  const profile = buildingProfile(layout, shell);
  const palette = PALETTES[profile];
  const elevations = elevationSpans(shell, Number(layout.frame?.heading_deg) || 0)
    .filter(span => span.length > .01)
    .map(span => ({...span, canvas:elevationTexture(palette,profile,span,height,createCanvas)}));
  return {height, profile, elevations, foundation:palette.foundation};
}

export function elevationAtlas(elevations, createCanvas) {
  const perimeter = elevations.reduce((sum, span) => sum + span.length,0);
  const width = Math.max(1,Math.ceil(Math.min(4096,perimeter*10)));
  const height = Math.max(2,...elevations.map(span => span.canvas.height));
  const canvas = createCanvas(width,height);
  const ctx = canvas.getContext('2d');
  let walked = 0;
  for (const span of elevations) {
    const from = Math.round(width * walked / perimeter);
    walked += span.length;
    const to = Math.round(width * walked / perimeter);
    if (to > from) ctx.drawImage(span.canvas,from,0,to-from,height);
  }
  return canvas;
}
