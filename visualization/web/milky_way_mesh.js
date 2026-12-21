// ICRS directions of the Galactic axes (Gaia DR3, section 4.1.7).
const GALACTIC_CENTRE=[-.05487556,-.87343709,-.48383502];
const GALACTIC_EAST=[.49410943,-.44482963,.74698224];
const GALACTIC_NORTH=[-.86766615,-.19807637,.45598378];
const RAD=Math.PI/180;
const HALF_WIDTH=24;
const LON_STEPS=360;
const LAT_STEPS=48;
const smooth=t=>t*t*(3-2*t);
const mix=(a,b,t)=>a+(b-a)*t;
const gaussian=(value,width)=>Math.exp(-((value/width)**2));

function sample(x,y,period){
  let hash=Math.imul(x%period,374761393)+Math.imul(y,668265263);
  hash=Math.imul(hash^(hash>>>13),1274126177);
  return ((hash^(hash>>>16))>>>0)/4294967295;
}

// Wrap each grid around Galactic longitude so the band has no seam.
function noise(lon,lat,cell){
  const x=lon/cell,y=lat/cell,period=360/cell;
  const i=Math.floor(x),j=Math.floor(y),u=smooth(x-i),v=smooth(y-j);
  return mix(mix(sample(i,j,period),sample(i+1,j,period),u),
    mix(sample(i,j+1,period),sample(i+1,j+1,period),u),v);
}

function starlight(lon,lat){
  const centreAngle=Math.min(lon,360-lon);
  const clouds=.45*noise(lon,lat,12)+.34*noise(lon,lat,5)+.21*noise(lon,lat,2);
  const spine=lat-(noise(lon,0,30)-.5)*3;
  const central=gaussian(centreAngle,31);
  const disc=gaussian(spine,5+3*clouds);
  const bulge=central*gaussian(lat,12);
  const dustLane=gaussian(spine-(noise(lon,lat,6)-.5)*5,1.3+1.8*clouds);
  const transmission=1-dustLane*(.22+.50*noise(lon,lat,4));
  const edge=smooth(Math.min(1,(HALF_WIDTH-Math.abs(lat))/6));
  const glow=(disc*(.052+.202*clouds)+bulge*(.065+.132*clouds))*transmission*edge;
  return [glow,.16+.58*central+.16*clouds];
}

// The broad glow and dust lanes are a visual approximation. The mesh stays on
// the celestial sphere and uses the same camera transform as catalogue stars.
// Each vertex holds its direction, glow intensity and colour warmth.
export function milkyWayMesh(){
  const columns=LON_STEPS+1;
  const vertices=new Float32Array(columns*(LAT_STEPS+1)*5);
  const indices=new Uint16Array(LON_STEPS*LAT_STEPS*6);
  let indexOffset=0;
  for(let row=0;row<=LAT_STEPS;row++){
    const lat=-HALF_WIDTH+2*HALF_WIDTH*row/LAT_STEPS;
    const cosLat=Math.cos(lat*RAD),z=Math.sin(lat*RAD);
    for(let col=0;col<=LON_STEPS;col++){
      const lon=360*(col%LON_STEPS)/LON_STEPS,angle=lon*RAD;
      const x=cosLat*Math.cos(angle),y=cosLat*Math.sin(angle);
      const vertex=row*columns+col,offset=vertex*5;
      for(let axis=0;axis<3;axis++){
        vertices[offset+axis]=x*GALACTIC_CENTRE[axis]+y*GALACTIC_EAST[axis]+z*GALACTIC_NORTH[axis];
      }
      vertices.set(starlight(lon,lat),offset+3);
      if(row<LAT_STEPS&&col<LON_STEPS){
        const nextRow=vertex+columns;
        indices.set([vertex,vertex+1,nextRow,vertex+1,nextRow+1,nextRow],indexOffset);
        indexOffset+=6;
      }
    }
  }
  return {vertices,indices};
}
