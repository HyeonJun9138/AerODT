// Visualization: the small painted glyph an entity is drawn as between "a dot"
// and "a model".
//
// A glTF model is its own primitive: its own draw call, its own shader, its own
// uniforms. Thirty of them are fine and three hundred are not, which is why the
// scene holds only a couple of dozen resident at a time. Below that the choice
// used to be a three-pixel dot, and a dot says nothing about which way an
// aircraft is pointing.
//
// A billboard sits between the two. A whole collection of them is one draw call
// whatever the count, so hundreds cost about what one costs, and a glyph turned
// to the heading reads as traffic rather than as confetti.
//
// At low viewing angles use a small set of shared aircraft profiles, including
// the view along the fuselage where a heading projected onto the screen is
// unstable. From above, use a plan view. In the 3D map that view is turned in
// the world, along the aircraft's heading over the ground (headingAxis), so it
// points the way the aircraft goes whichever way the camera is turned or tilted;
// turned on the screen alone it only agreed with a camera looking north (2026-12-17).

// Painted at this many device pixels across and drawn smaller; a glyph scaled
// down reads cleanly, one scaled up does not.
export const ICON_PIXELS = 64;
// How wide the glyph is drawn on screen, before the near/far scale.
export const ICON_SIZE_PX = 18;

// The shapes, in a -1..1 box with the nose at -1 on the vertical axis, so a
// rotation of zero points up the screen and north.
const SHAPES = {
  // Keep negative space between the tailplane and wing at 16 px. A blunt
  // nose, broad wing and stepped nacelles also read without route colours.
  aircraft: [[0,-1],[.11,-.88],[.14,-.36],[.98,.06],[.98,.24],[.12,.06],
    [.09,.63],[.41,.84],[.41,.96],[0,.87],[-.41,.96],[-.41,.84],[-.09,.63],
    [-.12,.06],[-.98,.24],[-.98,.06],[-.14,-.36],[-.11,-.88]],
  uam: [[0,-.88],[.14,-.81],[.19,-.59],[.19,-.24],[.66,-.19],[.7,-.49],[.85,-.49],
    [.88,-.16],[.98,-.11],[.98,.1],[.84,.12],[.8,.67],[.66,.67],[.64,.12],
    [.18,.13],[.1,.57],[.49,.66],[.49,.83],[0,.8],[-.49,.83],[-.49,.66],[-.1,.57],
    [-.18,.13],[-.64,.12],[-.66,.67],[-.8,.67],[-.84,.12],[-.98,.1],[-.98,-.11],
    [-.88,-.16],[-.85,-.49],[-.7,-.49],[-.66,-.19],[-.19,-.24],[-.19,-.59],[-.14,-.81]],
  // A satellite has no heading worth drawing, so it gets a mark rather than a
  // pointer: a diamond reads the same whichever way it is turned.
  satellite: [[0, -0.8], [0.8, 0], [0, 0.8], [-0.8, 0]],
};
export const ICON_KINDS = Object.freeze(Object.keys(SHAPES));
// Whether the glyph means anything when it is turned. A satellite's does not.
export function turns(kind) {return kind !== 'satellite';}

// One canvas per kind, painted once and shared by every billboard of that kind.
// `createCanvas` is injected so this can be drawn and checked without a browser.
export function paintIcon(kind, colorCss, createCanvas = (w, h) => Object.assign(document.createElement('canvas'), {width: w, height: h})) {
  const points = SHAPES[kind] ?? SHAPES.aircraft;
  const canvas = createCanvas(ICON_PIXELS, ICON_PIXELS);
  const context = canvas.getContext('2d');
  const half = ICON_PIXELS / 2, radius = half * 0.86;
  context.clearRect(0, 0, ICON_PIXELS, ICON_PIXELS);
  const place = (x, y) => [half + x * radius, half + y * radius];
  context.beginPath();
  points.forEach(([x, y], index) => {
    const at = place(x, y);
    if (index === 0) context.moveTo(at[0], at[1]); else context.lineTo(at[0], at[1]);
  });
  context.closePath();
  context.fillStyle = colorCss;
  context.fill();
  // A dark edge, because the glyph is drawn over water, city and cloud alike and
  // a fill alone disappears into the pale ones.
  context.lineWidth = Math.max(1.5, ICON_PIXELS / 27);
  context.lineJoin = 'round';
  context.strokeStyle = 'rgba(8,18,26,.85)';
  context.stroke();
  return canvas;
}

// The view from the horizon. A signed aspect of ±3 is broadside, 0 is
// end-on, null is the plan view. Hysteresis prevents atlas changes on jitter.
export function profileAspect(position,axis,camera,previous=null) {
  const eye=camera?.positionWC,right=camera?.rightWC;
  if(!eye||!right)return null;
  const x=position.x-eye.x,y=position.y-eye.y,z=position.z-eye.z;
  const radial=position.x*x+position.y*y+position.z*z;
  const threshold=previous==null ? .42 : .52;
  const radius2=position.x*position.x+position.y*position.y+position.z*position.z;
  if(radial*radial>threshold*threshold*(x*x+y*y+z*z)*radius2)return null;
  const horizontal=3*(right.x*axis.x+right.y*axis.y+right.z*axis.z);
  if(!Number.isFinite(horizontal))return null;
  if(previous!=null&&Math.abs(horizontal-previous)<.64)return previous;
  return Math.max(-3,Math.min(3,Math.round(horizontal)))||0;
}

// Draw each aspect once on demand. The body foreshortens as the wing
// opens out. Preserve the label colour as a narrow stripe along the cabin.
export function paintProfile(aspect,colour,createCanvas=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h})) {
  const canvas=createCanvas(ICON_PIXELS,ICON_PIXELS),ctx=canvas.getContext('2d');
  const side=Math.abs(aspect)/3,body=7+19*side,span=26-18*side;
  const path=(points,fill,stroke=true)=>{
    ctx.beginPath();
    for(let i=0;i<points.length;i++){
      const [x,y]=points[i];
      ctx[i?'lineTo':'moveTo'](32+(aspect<0?-x:x),32+y);
    }
    ctx.closePath();ctx.fillStyle=fill;ctx.fill();
    if(stroke){ctx.lineJoin='round';ctx.strokeStyle='rgba(10,22,32,.84)';ctx.lineWidth=2;ctx.stroke();}
  };
  const tail=-body*.83;
  path([[tail,0],[tail-3,-12],[tail+2,-12],[tail+10,-3],[0,-2]],'#8096a6');
  path([[-body,-2],[body*.1,-7],[body*.64,-6],[body,-1],[body,4],[body*.68,7],
    [-body*.1,7],[-body*.48,3],[-body,1]],'#e2e9ed');
  path([[body*.01,-5],[body*.62,-5],[body*.87,-1],[0,0]],'#283f51',false);
  path([[0,3],[body,1],[body*.78,5],[0,6]],colour,false);
  path([[-span,-5],[span,-5],[span,-1],[-span,0]],'#c3d3dc');
  for(const x of [-span,span]){
    path([[x-3,-7],[x+3,-7],[x+3,-1],[x-3,-1]],'#496174');
  }
  return canvas;
}

// The unit vector along a heading over the ground at a place on the Earth (Earth-fixed axes): what a mark's
// up side is pointed along in the 3D view (a Cesium billboard's `alignedAxis`). The local up is taken from the
// Earth's centre, which is within a fifth of a degree of the true one: nothing a mark can show.
export function headingAxis(position, headingDeg, result = {x: 0, y: 0, z: 0}) {
  const {x, y, z} = position, length = Math.hypot(x, y, z) || 1;
  const ux = x / length, uy = y / length, uz = z / length;
  // East is the Earth's axis crossed with up; north is up crossed with east.
  const el = Math.hypot(uy, ux) || 1, ex = -uy / el, ey = ux / el;
  const nx = -uz * ey, ny = uz * ex, nz = ux * ey - uy * ex;
  const angle = headingDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  result.x = nx * c + ex * s; result.y = ny * c + ey * s; result.z = nz * c;
  return result;
}

// Cesium turns a billboard anticlockwise in screen space; a heading is degrees
// clockwise from north. The glyph is painted nose-up, so the rotation is the
// heading negated. An entity with no heading worth drawing is left square on.
export function iconRotation(kind, headingDeg) {
  if (!turns(kind) || !Number.isFinite(headingDeg) || headingDeg === 0) return 0;
  return -headingDeg * Math.PI / 180;
}
