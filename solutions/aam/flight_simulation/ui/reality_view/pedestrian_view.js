// Display the same gravity-aligned perspective windows used by the detector.
import {opticalRay,levelPoint} from '/visualization/fisheye_spatial.js';

const width=320,height=448,step=16,rad=Math.PI/180;
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const normalize=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};

function sourceGrid(rig,[cam,cx,cy,fov],attitude,side){
  const mount=rig.mounts[cam],axis=mount.direction_frd,top=mount.image_up_frd,lateral=cross(axis,top);
  const forward=opticalRay(mount,rig.hfov_deg,cx,cy),pitch=rad*attitude[0],roll=rad*attitude[1];
  const down=[-Math.sin(pitch),Math.cos(pitch)*Math.sin(roll),Math.cos(pitch)*Math.cos(roll)];
  let right=cross(down,forward);
  if(Math.hypot(...right)<.08)right=lateral.map((v,i)=>v-dot(lateral,forward)*forward[i]);
  right=normalize(right);
  const up=normalize(cross(right,forward)),focal=width/(2*Math.tan(rad*fov/2)),grid=[];
  for(let y=0;y<=height;y+=step){
    const row=[];
    for(let x=0;x<=width;x+=step){
      const ray=normalize(forward.map((v,k)=>v+(x-width/2)/focal*right[k]-(y-height/2)/focal*up[k]));
      const r=dot(ray,lateral),u=dot(ray,top),radius=Math.acos(Math.max(-1,Math.min(1,dot(ray,axis))))/(rig.hfov_deg*rad/2);
      const scale=radius/Math.max(1e-9,Math.hypot(r,u));
      row.push([(1+r*scale)*side/2,(1-u*scale)*side/2]);
    }
    grid.push(row);
  }
  return grid;
}

export class PedestrianView {
  bearing(view,pose){
    const [cam,x,y]=view,rig=pose.rig,ray=opticalRay(rig.mounts[cam],rig.hfov_deg,x,y);
    const [east,,south]=levelPoint(ray,pose);
    return Math.hypot(east,south)>.10?Math.round((pose.heading_deg+Math.atan2(east,-south)/rad+360)%360)%360:null;
  }
  draw(canvas,source,detail,rig,showBoxes=true){
    if(!rig||!detail?.views?.length||!detail.attitude||!detail.outlines)return false;
    const count=detail.views.length;
    if(canvas.width!==width*count||canvas.height!==height){canvas.width=width*count;canvas.height=height;}
    const ctx=canvas.getContext('2d'),side=source.width/2;
    this.tile??=document.createElement('canvas');
    if(this.tile.width!==side||this.tile.height!==side)this.tile.width=this.tile.height=side;
    this.reader??=this.tile.getContext('2d',{willReadFrequently:true});
    const output=ctx.createImageData(width*count,height),out=new Uint32Array(output.data.buffer);
    for(const [index,view] of detail.views.entries()){
      const cam=view[0];
      this.reader.drawImage(source,cam%2*side,Math.floor(cam/2)*side,side,side,0,0,side,side);
      const rgb=new Uint32Array(this.reader.getImageData(0,0,side,side).data.buffer);
      const grid=sourceGrid(rig,view,detail.attitude,side);
      for(let j=0;j<height/step;j++)for(let i=0;i<width/step;i++){
        const [a,b]=[grid[j][i],grid[j][i+1]],[c,d]=[grid[j+1][i],grid[j+1][i+1]];
        for(let k=0;k<step;k++){
          const f=(k+.5)/step,u=a[0]+(c[0]-a[0])*f,v=a[1]+(c[1]-a[1])*f;
          const du=(b[0]+(d[0]-b[0])*f-u)/step,dv=(b[1]+(d[1]-b[1])*f-v)/step;
          let at=(j*step+k)*output.width+index*width+i*step;
          for(let m=0;m<step;m++,at++){
            const x=Math.floor(u+(m+.5)*du),y=Math.floor(v+(m+.5)*dv);
            if(x>=0&&x<side&&y>=0&&y<side)out[at]=rgb[y*side+x];
          }
        }
      }
    }
    ctx.putImageData(output,0,0);
    if(!showBoxes)return true;
    ctx.lineWidth=2;ctx.font='bold 12px sans-serif';
    detail.outlines.forEach(([index,l,t,r,b],i)=>{
      const x=index*width+l;ctx.strokeStyle='#58ffdc';ctx.strokeRect(x,t,r-l,b-t);
      const id=String(detail.identities?.[i]??'');
      ctx.fillStyle='#163f42';ctx.fillRect(x,Math.max(0,t-13),ctx.measureText(id).width+5,13);
      ctx.fillStyle='white';ctx.fillText(id,x+2,Math.max(11,t-2));
    });
    return true;
  }
}
