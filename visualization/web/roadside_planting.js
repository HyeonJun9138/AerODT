// Estimated landscaping on the new terminal approaches. Only the rows
// which the earlier aerial photograph cannot supply are specified here.
// The grove worker still chooses the trees, seasons, height and clearances.
import {placePixel,hash} from './grove_planting.js';

const beds=new Map();
function plant(lon,lat,east,north,crown,form='tree'){
  const {x,y}=placePixel(lon+east/(111320*Math.cos(lat*Math.PI/180)),lat+north/110991);
  const key=Math.floor(x/256)+65536*Math.floor(y/256);
  if(!beds.has(key))beds.set(key,[]);
  beds.get(key).push({x:x%256,y:y%256,crown,form});
}

function jamsil(x,y,crown,form){
  plant(127.07181,37.512246,x,y,crown,form);
}
// The ground road mask leaves elevated ways open. At the low end of the
// Olympic-daero exit the taller crowns would emerge through the curve.
export const rampClearance=[
  [-257,631],[-239,623],[-224,604],[-210,570],[-199,544],[-191,566],
  [-202,602],[-213,623],[-232,641],[-253,647],
].map(([e,n])=>({longitude:127.07181+e/88409,latitude:37.512246+n/110991}));
// The bankside walk, clear of both pedestrian links and the access road.
for(let y=-88;y<275;y+=13){
  if(Math.abs(y-114)<8||Math.abs(y-20)<6)continue;
  jamsil(-133.1-.136*y,y,4.8+1.4*hash(y,7));
}
for(let y=-30;y<265;y+=3){
  if(Math.abs(y-112)<6||hash(y,12)<.23)continue;
  jamsil(-140.9-.136*y-2.6*hash(y,11),y,1.4+hash(y,8),'shrub');
}
// Passenger drop-off, north drive and the island inside the roundabout.
for(let y=-72;y<33;y+=12)jamsil(121.5-.197*y,y,4.5+hash(y,17));
// Paired shade trees in the three planting beds beside the seats.
for(const [x,y] of [[108,14],[111,-23],[104,-62]])for(const side of [-1,1]){
  jamsil(x-.8*side,y+4*side,5.4);
  jamsil(x+1.65-.28*side,y+1.4*side,1.7,'shrub');
}
for(let x=-77;x<=-15;x+=13)jamsil(x,159+x*.14,4.8+hash(x,22));
jamsil(111.5,147.7,5.2);
for(let i=0;i<16;i++){
  const a=i*Math.PI/8;
  jamsil(111.5+6*Math.cos(a),147.7+6*Math.sin(a),2.1,'shrub');
}
// The two exits from Seoul Bridge open into a planted median on the
// Yeongdeungpo side. Leave a clear nose at each end.
for(const s of [5,8,11,14]){
  plant(126.920426,37.52479,-286+.786*s,-372+.618*s,1.9,'shrub');
}
for(let s=329;s<496;s+=11){
  plant(126.920426,37.52479,-286-.786*s,-372-.618*s,5.6+1.5*hash(s,3));
  for(const sign of [-1,1]){
    const d=sign*(6+3*hash(s,sign));
    plant(126.920426,37.52479,-286-.786*s+.618*d,-372-.618*s-.786*d,2.5,'shrub');
  }
}

export function roadsideBeds(x,y){
  return beds.get(x+65536*y);
}
