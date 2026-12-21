// A short-lived colour distribution belongs to the photographed outline of one street object.
export function outlineAppearance(crop,side,packed,rgb){
  if(!rgb||!packed)return null;
  const [l,t,r,b]=crop.box,ox=crop.cam%2*side,oy=Math.floor(crop.cam/2)*side;
  const bins=new Float32Array(16),dx=Math.max(1,Math.ceil((r-l)/14)),dy=Math.max(1,Math.ceil((b-t)/14));
  let count=0,weight=0,colour=0;
  for(let y=Math.max(0,Math.ceil(t));y<Math.min(side,b);y+=dy)
    for(let x=Math.max(0,Math.ceil(l));x<Math.min(side,r);x+=dx){
      const i=4*((oy+y)*2*side+ox+x);
      if(packed[i]!==crop.label||packed[i+2]<.55*255)continue;
      const red=rgb[i]/255,green=rgb[i+1]/255,blue=rgb[i+2]/255;
      const maximum=Math.max(red,green,blue),chroma=maximum-Math.min(red,green,blue);
      const saturation=chroma/Math.max(maximum,.08),bright=.21*red+.72*green+.07*blue;
      const q=packed[i+2]/255;
      const hue=(Math.atan2(Math.sqrt(3)*(green-blue),2*red-green-blue)/(2*Math.PI)+1)%1;
      const coloured=Math.max(0,Math.min(.8,(saturation-.12)*1.6))*Math.min(1,maximum*5);
      bins[Math.min(9,Math.floor(10*hue))]+=q*coloured;
      bins[10+Math.min(5,Math.floor(bright*6))]+=q*(1-coloured);
      colour+=q*coloured;weight+=q;count++;
    }
  if(count<12)return null;
  return {bins:Array.from(bins,v=>v/weight),pixels:count,colour:colour/weight};
}

export function appearanceDistance(a,b){
  if(!a||!b)return null;
  let overlap=0;
  for(let k=0;k<a.bins.length;k++)overlap+=Math.sqrt(a.bins[k]*b.bins[k]);
  return Math.sqrt(Math.max(0,1-Math.min(1,overlap)));
}

export function observedAppearance(object){
  let best=object.detectorCrop?.appearance;
  for(const crop of object.detectorCrops??[]){
    if(crop.appearance&&(!best||crop.appearance.pixels>best.pixels))best=crop.appearance;
  }
  return best;
}

