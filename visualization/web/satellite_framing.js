// How a pressed satellite is looked at on the main map (globe.js focusSatellite).
//
// From behind and a little above, along the way it is going: the Earth's horizon runs across the
// upper part of the picture and the ground ahead is the ground that was under the middle of the
// screen. From far away the camera does not fly there: a still of the picture as it was stays over
// the map while the camera is put a little way back along that line, and as the still fades the
// camera eases in to the satellite. A flight from the whole Earth (35,000 km to 300 m in 3.5 s, the
// view turning up to 555 degrees a second, 2026-12-20) was too long and made the view swim.
//
// Pure functions of plain numbers: no engine objects.
export const SATELLITE_FRAMING=Object.freeze({
  // The model is a few times its own size away: big enough to read, the Earth behind it.
  sizeTimes:5,least:60,
  // A satellite drawn as a dot (no model shown) is framed from further off.
  unsized:1500,
  // The middle of the picture looks this far below the horizon, so the horizon sits in the upper third.
  belowHorizon:6*Math.PI/180,
  pitch:Object.freeze([-1.4,-.2]),
});
export const SATELLITE_CUT=Object.freeze({
  // Further than this many framings away the camera is cut there, not flown.
  farTimes:4,
  // The still stays at least the first and at most the second (ms), and fades over fadeMs.
  bounds:Object.freeze([100,600]),fadeMs:320,
  // Behind the still the camera stands this many framings back and eases in over pushMs once the still fades.
  pushFrom:3.2,pushMs:900,
  // A press from close by is a glide, never longer than this (ms).
  glideMs:1400,
});

// How far the camera stays from a satellite of this size (metres; 0 for one with no model shown).
export function satelliteRange(size){
  return size>0?Math.max(SATELLITE_FRAMING.least,size*SATELLITE_FRAMING.sizeTimes):SATELLITE_FRAMING.unsized;
}
// The pitch that puts the horizon above the middle of the picture: at height h over a sphere of
// radius R the horizon lies acos(R/(R+h)) below the local horizontal. A high orbit looks down at
// the Earth; the clamp keeps it off a straight-down view.
export function satellitePitch(height,radius=6371000){
  const h=Number.isFinite(height)?Math.max(0,height):0;
  const dip=Math.acos(Math.min(1,radius/(radius+h)));
  const [low,high]=SATELLITE_FRAMING.pitch;
  return Math.max(low,Math.min(high,-(dip+SATELLITE_FRAMING.belowHorizon)));
}
// The heading of travel at `position` (Earth-fixed metres) from where it was a moment before,
// clockwise from north in radians; NaN when the two are the same place or either is unknown.
export function travelHeading(before,position){
  if(!before||!position)return NaN;
  const {x,y,z}=position,r=Math.hypot(x,y,z);
  if(!(r>0)||![before.x,before.y,before.z].every(Number.isFinite))return NaN;
  const lon=Math.atan2(y,x),lat=Math.asin(Math.max(-1,Math.min(1,z/r)));
  const dx=x-before.x,dy=y-before.y,dz=z-before.z;
  const east=-Math.sin(lon)*dx+Math.cos(lon)*dy;
  const north=-Math.sin(lat)*Math.cos(lon)*dx-Math.sin(lat)*Math.sin(lon)*dy+Math.cos(lat)*dz;
  if(!(Math.hypot(east,north)>1e-6))return NaN;
  return Math.atan2(east,north);
}
// How long the glide from close by takes (ms): the usual approach timing, capped.
export function satelliteGlideMs(from,to){
  const ratio=Math.abs(Math.log(Math.max(1,from)/Math.max(1,to)));
  return Math.min(SATELLITE_CUT.glideMs,900+250*ratio);
}
