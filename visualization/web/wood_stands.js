// Where the pines of the hills stand. The ground draws the woods beyond the last tree by a pattern out of the detail map
// (ground_surface.js); the trees in front of them are planted by the same one, so that a stand runs on from one into the
// other and nobody sees where the trees end.
import {DETAIL_MAP_SIZE} from './detail_map.js';
import {EVERGREEN_SHARE} from './season_palette.js';

// Weights of stands and clearings of some 200 m (two), of 60 m, of a tilt to the north, and what the sum has to pass.
export const PINES=Object.freeze({broad:Object.freeze([1.15,.75]),other:.25,north:-.30,from:.54*(.5-EVERGREEN_SHARE.hill),soft:.09});
// The repeats of the pattern in metres, and the turn of the wider one, as in ground_surface.js aerodtStands().
export const STANDS=Object.freeze({wide:5200,narrow:1270,shift:77,turn:Object.freeze([.83,.557])});

// The four numbers of aerodtStands() at a place, east and north in metres on the ground's grid; pixels: the detail map.
export function standsAt(pixels,east,north,out=[0,0,0,0]){
  const size=DETAIL_MAP_SIZE,read=(x,y,channel)=>{
    x=x*size-.5;y=y*size-.5;
    const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,m=size-1,at=(a,b)=>pixels[4*((b&m)*size+(a&m))+channel];
    return ((at(i,j)*(1-u)+at(i+1,j)*u)*(1-v)+(at(i,j+1)*(1-u)+at(i+1,j+1)*u)*v)/255-.5;
  };
  const [c,s]=STANDS.turn,x=(c*east-s*north)/STANDS.wide,y=(s*east+c*north)/STANDS.wide;
  const p=(east+STANDS.shift)/STANDS.narrow,q=(north+STANDS.shift)/STANDS.narrow;
  out[0]=read(x,y,0);out[1]=read(x,y,2);out[2]=read(p,q,1);out[3]=read(p,q,2);
  return out;
}
// Share of evergreens at a place, 0..1. `north`: the ground's tilt that way, `more`: what else speaks for them there.
// Without the pattern they are as many as anywhere.
export function pineShare(stands,north=0,more=0){
  const {broad,other,from,soft}=PINES;
  const sum=(stands?broad[0]*stands[0]+broad[1]*stands[1]+other*stands[3]:from-.03)+PINES.north*north+more-from;
  const t=Math.min(1,Math.max(0,(sum+soft)/(2*soft)));
  return t*t*(3-2*t);
}
