// Orthographic width of a rectangular footprint seen along azimuth a is
// L |sin(a-yaw)| + W |cos(a-yaw)|. Diversity is measured in the world frame.
const pi=Math.PI;
const angleGap=(a,b)=>Math.acos(Math.min(1,Math.abs(Math.cos(a-b))));
const median=values=>values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];

function solve(rows,yaw){
  let aa=0,ab=0,bb=0,ay=0,by=0;
  const terms=rows.map(sample=>{
    const a=Math.abs(Math.sin(sample.bearing-yaw)),b=Math.abs(Math.cos(sample.bearing-yaw));
    aa+=a*a;ab+=a*b;bb+=b*b;ay+=a*sample.breadth;by+=b*sample.breadth;
    return [a,b,sample.breadth];
  });
  const det=aa*bb-ab*ab;
  if(det<.04*aa*bb)return null;
  const length=(ay*bb-by*ab)/det,width=(by*aa-ay*ab)/det;
  if(width<.8||width>4.5||length<2||length>20||length<1.37*width)return null;
  const error=Math.sqrt(terms.reduce((sum,[a,b,s])=>sum+(a*length+b*width-s)**2,0)/rows.length);
  return {yaw,length,width,error};
}

export function observedFootprint(rows){
  if(rows.length<7||Math.max(...rows.map(r=>r.time))-Math.min(...rows.map(r=>r.time))<.6)return null;
  if(!rows.some((v,i)=>rows.slice(i+1).some(w=>angleGap(v.bearing,w.bearing)>pi/3)))return null;
  const fits=[];
  for(let deg=0;deg<180;deg+=2){
    const fit=solve(rows,deg*pi/180);
    if(fit)fits.push(fit);
  }
  fits.sort((a,b)=>a.error-b.error);
  const best=fits[0];
  if(!best||best.error>Math.max(.13,.055*best.length))return null;
  // In a single quadrant multiple rectangles project to indistinguishable widths.
  // Resolve a body axis only if every comparable fit agrees on direction and size.
  const contenders=fits.filter(f=>f.error<=best.error+Math.max(.035,.014*best.length));
  if(contenders.some(f=>angleGap(f.yaw,best.yaw)>15*pi/180||
    Math.abs(f.width-best.width)>.35*best.width||Math.abs(f.length-best.length)>.22*best.length))return null;
  return {...best,height:median(rows.map(r=>r.height))};
}

export function updateVehicleFootprint(track,object,heading,time){
  const g=object.measurement;
  if(![2,11,12].includes(object.label)||!object.instance||!g||
     !['optical_extent','calibrated_outline','silhouette'].includes(g.kind)||
     !(object.q>=.55&&g.dimensions.height>.55&&g.dimensions.length>.75))return;
  const bearing=Math.atan2(g.center[0],g.center[2])-heading;
  const samples=(track.footprintViews??[]).filter(s=>time-s.time<4.5);
  const row={time,bearing,breadth:g.dimensions.length,height:g.dimensions.height,q:object.q};
  const repeated=samples.findIndex(s=>angleGap(s.bearing,bearing)<5*pi/180);
  if(repeated===-1)samples.push(row);
  else if(row.q>=samples[repeated].q)samples[repeated]=row;
  if(samples.length>24)samples.shift();
  track.footprintViews=samples;
  if(repeated!==-1)return;
  const fit=observedFootprint(samples);
  if(fit)track.footprint={...fit,time};
}

