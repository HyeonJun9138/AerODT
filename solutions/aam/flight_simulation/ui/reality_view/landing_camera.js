const columns=40,rows=32;
const skyMargin=.04,viewHeight=.58;
const nearShoulderRow=Math.floor((.31-skyMargin)*rows/viewHeight);
const departureSlots=[4,2,3,5];
const lensBearing=[0,0,-90,90,0,180];

export function lensRgbTile(pixels,side,slot,bottomUp=true){
  if(!(pixels instanceof Uint8Array)||!Number.isInteger(side)||side<1)return null;
  const area=side*side;
  if(pixels.byteLength===area*18){
    return {data:pixels.subarray(3*area*slot,3*area*(slot+1)),width:side,height:side,channels:3};
  }
  if(pixels.byteLength!==area*24)return null;
  const data=new Uint8ClampedArray(area*4),stride=4*side;
  for(let y=0;y<side;y++){
    const row=Math.floor(slot/2)*side+y;
    const start=((bottomUp?3*side-1-row:row)*2+slot%2)*stride;
    data.set(pixels.subarray(start,start+stride),y*stride);
  }
  return {data,width:side,height:side,channels:4};
}

export const downwardRgbTile=(pixels,side)=>lensRgbTile(pixels,side,1);

function sampleForegroundView(image){
  const {width,height,channels,data}=image,samples=new Uint8Array(columns*rows*3);
  for(let y=0,j=0;y<rows;y++)for(let x=0;x<columns;x++,j+=3){
    // Ignore the rotor/ground at the bottom and inspect the near upright silhouette zone.
    const pixel=channels*(Math.floor((skyMargin+viewHeight*(y+.5)/rows)*height)*width+
      Math.floor((.04+.92*(x+.5)/columns)*width));
    samples[j]=data[pixel];samples[j+1]=data[pixel+1];samples[j+2]=data[pixel+2];
  }
  return samples;
}

function nearbyForeground(frame,reference){
  const changed=new Uint8Array(columns*rows);
  for(let i=0;i<changed.length;i++){
    const at=3*i;
    const r=Math.abs(frame[at]-reference[at]),g=Math.abs(frame[at+1]-reference[at+1]),b=Math.abs(frame[at+2]-reference[at+2]);
    changed[i]=Number(r+g+b>61&&Math.max(r,g,b)>24);
  }
  let count=0,nearPixels=0,sumX=0,firstY=rows,lastY=-1;
  for(let y=1;y<rows-1;y++)for(let x=1;x<columns-1;x++){
    const i=columns*y+x;
    if(!changed[i]||!(changed[i-1]||changed[i+1])||!(changed[i-columns]||changed[i+columns]))continue;
    count++;firstY=Math.min(firstY,y);lastY=y;
    if(y<=nearShoulderRow){nearPixels++;sumX+=x;}
  }
  // At the launch camera's height a close upright silhouette reaches into
  // the upper part of the lens. Normal street traffic farther down stays low.
  if(count<13||lastY-firstY<5||nearPixels<7)return null;
  return {samples:count,x:sumX/nearPixels};
}

export class DepartureImageGuard {
  constructor(){this.background=new Map();this.time=0;}
  observe(views,time=this.time+.16){
    this.time=time;
    let obstruction=null;
    for(const {slot,image} of views){
      const frame=sampleForegroundView(image),view=this.background.get(slot);
      if(!view){this.background.set(slot,{frame,reference:frame,changedAt:-Infinity});continue;}
      const foreground=nearbyForeground(frame,view.reference);
      if(foreground&&nearbyForeground(frame,view.frame))view.changedAt=time;
      view.frame=frame;
      // Once a static background change settles, refresh the reference.
      // The ordinary detector independently tests people and animals.
      if(!foreground||time-view.changedAt>.92){
        view.reference=frame;
        continue;
      }
      if(foreground.samples<=(obstruction?.samples??0))continue;
      const u=.04+.92*(foreground.x+.5)/columns;
      const angle=Math.atan((2*u-1)*Math.tan(50*Math.PI/180))*180/Math.PI;
      obstruction={relative_deg:((lensBearing[slot]+angle+540)%360)-180,samples:foreground.samples};
    }
    return obstruction;
  }
}

export class LandingCamera {
  constructor(optics){
    this.optics=optics;
    this.departure=new DepartureImageGuard();
    this.last=-Infinity;
  }
  select(point){
    if(point)this.optics.select(point);
    else this.optics.clearSelection();
  }
  observe(frame,side){
    if(frame.pose.time_s-this.last<.145)return null;
    if(this.canvas?.width!==side){
      this.canvas=new OffscreenCanvas(side,side);
      this.context=this.canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      this.rgba=this.context.createImageData(side,side);
    }
    let image=downwardRgbTile(frame.pixels,side);
    if(!image){
      const size=frame.bitmap?.width/2;
      if(!size||frame.bitmap.height!==3*size)return null;
      this.context.drawImage(frame.bitmap,size,0,size,size,0,0,side,side);
      const picture=this.context.getImageData(0,0,side,side);
      image={data:picture.data,width:side,height:side,channels:4};
    }else{
      if(image.channels===4)this.rgba.data.set(image.data);
      else{
        const {data}=image,out=this.rgba.data;
        for(let i=0,j=0;i<data.length;i+=3,j+=4){
          out[j]=data[i];out[j+1]=data[i+1];out[j+2]=data[i+2];out[j+3]=255;
        }
      }
      this.context.putImageData(this.rgba,0,0);
    }
    this.last=frame.pose.time_s;
    const reading=this.optics.observe(image,frame.pose,frame.sequence);
    const bitmap=this.canvas.transferToImageBitmap();
    try{
      let departure=null;
      if(frame.groundScan){
        const views=[];
        for(const slot of departureSlots){
          let picture=lensRgbTile(frame.pixels,side,slot);
          if(!picture&&frame.bitmap){
            const size=frame.bitmap.width/2;
            this.context.drawImage(frame.bitmap,(slot%2)*size,Math.floor(slot/2)*size,size,size,0,0,side,side);
            picture={data:this.context.getImageData(0,0,side,side).data,width:side,height:side,channels:4};
          }
          if(picture)views.push({slot,image:picture});
        }
        departure=this.departure.observe(views,frame.pose.time_s);
      }
      return {...reading,departure,sequence:frame.sequence,bitmap};
    }catch(error){
      bitmap.close();
      throw error;
    }
  }
}
