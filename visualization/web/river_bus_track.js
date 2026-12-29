// Where every river bus is at a moment: the timetable and the tracks of tools/visual_assets/build_river_bus.py.
// Pure: the picture calls it, and so do the tests.
//
// Eight ships are under way at any hour, three between Magok and Yeouido, five between Yeouido and Jamsil, the
// latter by way of Apgujeong and Oksu in turn. A ship's place is a function of the time alone: a hidden page, a paused
// or a faster clock find it where it belongs.
export async function readRiverBus(buffer){
  const head=new DataView(buffer);
  if(buffer.byteLength<16||head.getUint32(0)!==0x52425331)throw Error('Not the river buses');
  const stream=new Blob([new Uint8Array(buffer,4)]).stream().pipeThrough(new DecompressionStream('deflate'));
  const raw=await new Response(stream).arrayBuffer(),size=new DataView(raw).getUint32(0,true);
  const data=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,4,size)));
  let at=4+size;
  data.vertices=new Uint8Array(raw,at,data.corners*16);at+=data.corners*16;
  data.triangles=new Uint16Array(raw,at,data.indices);at+=data.indices*2;at+=-at&3;
  const steps=new Int16Array(raw,at);
  for(const track of Object.values(data.tracks)){
    const n=track.points,x=track.x=new Float64Array(n+2),y=track.y=new Float64Array(n+2),h=track.h=new Float64Array(n+2);
    let [e,o,a]=track.first;
    for(let i=0,k=track.at*3;i<n;i++){
      if(i){e+=steps[k++];o+=steps[k++];a+=steps[k++];}
      x[i+1]=e*.01;y[i+1]=o*.01;h[i+1]=a*data.heading;
    }
    // One more point beyond either end, so that the curve ends in its end and not short of it.
    for(const p of [x,y,h]){p[0]=2*p[1]-p[2];p[n+1]=2*p[n]-p[n-1];}
  }
  data.ships=data.lines.flatMap(line=>Array.from({length:line.ships},(_,k)=>({line,offset:line.phase+k*line.stride})));
  return data;
}
// The uniform cubic B-spline: its bend never jumps.
export function onTrack(track,share,out={}){
  const u=Math.max(0,Math.min(1,share))*(track.points-1),i=Math.min(track.points-2,Math.floor(u)),f=u-i,g=1-f;
  const a=g*g*g/6,b=(3*f*f*f-6*f*f+4)/6,c=(3*g*g*g-6*g*g+4)/6,d=f*f*f/6,{x,y,h,level}=track;
  out.x=a*x[i]+b*x[i+1]+c*x[i+2]+d*x[i+3];
  out.y=a*y[i]+b*y[i+1]+c*y[i+2]+d*y[i+3];
  out.heading=a*h[i]+b*h[i+1]+c*h[i+2]+d*h[i+3];
  const v=share*(level.length-1),j=Math.max(0,Math.min(level.length-2,Math.floor(v)));
  out.level=level[j]+(level[j+1]-level[j])*Math.max(0,Math.min(1,v-j));
  return out;
}
const eased=x=>x*x*x-x*x*x*x/2;
// Metres made good and speed, t seconds after casting off: way is gathered and lost along x * x * (3 - 2x).
export function sailed(t,takes,up,down,length,out={}){
  const speed=length/(takes-(up+down)/2);
  t=Math.max(0,Math.min(takes,t));
  const x=Math.min(1,t/up),y=Math.max(0,(t-takes+down)/down);
  out.metres=speed*(up*eased(x)+Math.max(0,t-up)-down*eased(y));
  out.speed=speed*(x*x*(3-2*x)-y*y*(3-2*y));
  return out;
}
const run={},near={};
// Metres east and north on the plane of the data, the level of the water, heading (radians from east, left hand),
// speed (m/s), turning to the right (rad/s), and the pier a ship lies at, if it does.
export function shipAt(data,index,seconds,out={}){
  const {line,offset}=data.ships[index],now=((seconds-offset)%line.round+line.round)%line.round;
  let k=line.legs.length-1;
  while(k>0&&line.legs[k][1]>now)k--;
  const [way,departs,takes,up,down]=line.legs[k],track=data.tracks[way],t=now-departs;
  sailed(t,takes,up,down,track.length,run);
  const share=run.metres/track.length;
  onTrack(track,share,out);
  out.speed=run.speed;out.way=way;out.pier=t>=takes?way.slice(way.indexOf('>')+1):null;
  // How fast it turns now, over the few metres round it.
  const step=6/track.length;
  const ahead=onTrack(track,Math.min(1,share+step),near).heading,behind=onTrack(track,Math.max(0,share-step),near).heading;
  out.turn=-(ahead-behind)/((Math.min(1,share+step)-Math.max(0,share-step))*track.length)*run.speed;
  return out;
}
