// Local surface details for the test section. No panoramas or camera-facing
// architecture: each texture is sized for a physical piece of the room.
import * as T from 'three';

function texture(w,h,draw){
  const c=document.createElement('canvas');c.width=w;c.height=h;
  // Static grain maps read back all pixels before the first GPU upload.
  draw(c.getContext('2d',{willReadFrequently:w>=512}),w,h);
  const m=new T.CanvasTexture(c);
  m.colorSpace=T.SRGBColorSpace;m.anisotropy=4;
  return m;
}

function grain(ctx,w,h,strength,seed=949){
  const noise=()=>(((seed=(Math.imul(1664525,seed)+1013904223)|0)>>>0)/4294967296-.5)*strength;
  const image=ctx.getImageData(0,0,w,h),data=image.data;
  for(let y=0;y<h;y++){
    const scratch=noise()*.35;
    for(let i=y*w*4;i<(y+1)*w*4;i+=4){
      const d=scratch+noise();
      data[i]+=d;data[i+1]+=d;data[i+2]+=d;
    }
  }
  ctx.putImageData(image,0,0);
}

function wash(ctx,x,y,width,height,stops,vertical=true){
  const fill=ctx.createLinearGradient(x,y,x+(vertical?0:width),y+(vertical?height:0));
  stops.forEach(([position,color])=>fill.addColorStop(position,color));
  ctx.fillStyle=fill;ctx.fillRect(x,y,width,height);
}

function fastener(ctx,x,y,r){
  for(const [offset,scale,c] of [[.8,1.22,'#dbe2ec66'],[0,1.13,'#151b23'],[-.4,.78,'#909da6'],[0,.47,'#242932']]){
    ctx.fillStyle=c;ctx.beginPath();ctx.arc(x,y+offset,r*scale,0,Math.PI*2);ctx.fill();
  }
}

export function panelMap(kind){
  const perforated=kind==='vent',floor=kind==='floor';
  return texture(512,512,(ctx,w,h)=>{
    const tones=floor?['#656c74','#878f95','#7c858c']:
      perforated?['#939da8','#65717d','#49535d']:['#7a8591','#606a72','#747f88'];
    wash(ctx,0,0,w,h,[[0,tones[0]],[.53,tones[1]],[1,tones[2]]]);
    wash(ctx,0,0,w,h,[[0,'#0a141d42'],[.06,'#0000'],[.69,'#fff1'],[.97,'#0000'],[1,'#0a141d40']],false);
    if(perforated){
      const holes=new Path2D();
      for(let y=30;y<496;y+=17)for(let x=38;x<490;x+=74){
        holes.roundRect(x,y,65,6,3);
      }
      ctx.translate(0,1.6);ctx.fillStyle='#c5d0da99';ctx.fill(holes);
      ctx.translate(0,-1.6);ctx.fillStyle='#17212c';ctx.fill(holes);
      ctx.strokeStyle='#10182199';ctx.lineWidth=1.5;ctx.stroke(holes);
    }
    for(const [inset,color] of [[1.5,'#151b22'],[4,'#a2adb8']]){
      ctx.strokeStyle=color;ctx.lineWidth=inset>2?1:3;
      ctx.strokeRect(inset,inset,w-2*inset,h-2*inset);
    }
    for(const x of [15,w-15])for(const y of [15,256,h-15])fastener(ctx,x,y,3.8);
    grain(ctx,w,h,17);
  });
}

export function turntableMap(){
  return texture(1024,1024,(ctx,w,h)=>{
    ctx.translate(w/2,h/2);
    const metal=ctx.createRadialGradient(0,0,20,0,0,512);
    for(const [stop,c] of [[0,'#262f36'],[.35,'#56616b'],[.88,'#76808b'],[.89,'#404a54'],
      [.92,'#5a6168'],[.93,'#313844'],[.985,'#44505a'],[1,'#131a24']])metal.addColorStop(stop,c);
    ctx.fillStyle=metal;ctx.fillRect(-512,-512,w,h);
    for(const r of [110,118,120,192,320,446,451,470,502,508]){
      ctx.strokeStyle=r===446?'#d3dee8':'#1c242dbb';ctx.lineWidth=r===508?7:1.5;
      ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke();
    }
    for(let j=0;j<360;j++){
      ctx.rotate(Math.PI/180);
      ctx.fillStyle=j%30===0?'#ffc748':'#dbe2e7';
      ctx.fillRect(-.85,473,1.7,j%10===0?25:j%5===0?16:7);
      if(j%15===0)fastener(ctx,0,459,4.8);
      if(j%45===0){
        fastener(ctx,0,136,5);
        ctx.fillStyle='#14192099';ctx.fillRect(0,120,1.4,325);
      }
      if(j%30===0){
        ctx.save();ctx.rotate(Math.PI);ctx.textAlign='center';ctx.font='bold 16px monospace';
        ctx.fillStyle='#c9d1d8';ctx.fillText(String((j+90)%360),0,-411);ctx.restore();
      }
    }
    grain(ctx,w,h,21);
  });
}

// Thin running light with a soft spill along moulded housings.
export function lightMap(){
  return texture(256,64,(ctx,w,h)=>{
    wash(ctx,0,0,w,h,[[0,'#ffffff00'],[.28,'#f5fbff25'],[.43,'#ebf8ff74'],
      [.49,'#e5f5ffbf'],[.54,'#ebf8ff74'],[.72,'#f5fbff25'],[1,'#ffffff00']]);
    ctx.globalCompositeOperation='destination-in';
    wash(ctx,0,0,w,h,[[0,'#fff0'],[.11,'#ffff'],[.89,'#ffff'],[1,'#fff0']],false);
  });
}

export function meshMap(){
  const d=32,a=d*Math.sqrt(3)/2;
  const map=texture(6*d,Math.round(4*a),(ctx,w,h)=>{
    ctx.lineWidth=4;ctx.strokeStyle='#576675';
    ctx.fillStyle='#11203135';ctx.fillRect(0,0,w,h);
    for(let i=-1;i<=5;i++){
      for(let j=-1;j<=3;j++){
        ctx.beginPath();
        for(let k=0;k<=6;k++){
          const phi=Math.PI/3*k;
          ctx.lineTo(i*1.5*d+d*Math.cos(phi),(j*2+i%2)*a+d*Math.sin(phi));
        }
        ctx.stroke();
      }
    }
  });
  map.wrapS=map.wrapT=T.RepeatWrapping;map.repeat.set(15,26);
  return map;
}

// Four real readouts, shared between both galleries. Values come from the
// same sample as the test stand. These canvases never enter the document.
export function instrument(label,unit,precision,range,colour){
  const w=320,h=160;
  let previous;
  const map=texture(w,h,()=>{});
  const ctx=map.image.getContext('2d');
  function set(value,title=label,suffix=unit,limit=range,digits=precision){
    const formatted=Number.isFinite(value)?value.toFixed(digits):'—';
    const reading=title+suffix+limit+formatted;
    if(previous===reading)return;
    previous=reading;
    ctx.fillStyle='#071624';ctx.fillRect(0,0,w,h);
    ctx.fillStyle='#142d44';ctx.fillRect(0,0,w,38);
    ctx.textAlign='left';ctx.font='bold 21px Arial';ctx.fillStyle='#b9d7e8';ctx.fillText(title,13,27);
    ctx.fillStyle=colour;ctx.fillRect(w-27,14,12,12);
    ctx.fillStyle='#34495f';
    for(let j=0;j<25;j++)ctx.fillRect(12+j*12,132,9,12);
    const level=Number.isFinite(value)?Math.min(1,Math.abs(value)/limit):0;
    ctx.fillStyle=colour;
    for(let j=0;j<25*level;j++)ctx.fillRect(12+j*12,132,9,12);
    ctx.font='bold 69px monospace';ctx.fillText(formatted,12,109,225);
    ctx.fillStyle='#e6f7ff';ctx.textAlign='right';ctx.font='bold 26px Arial';ctx.fillText(suffix,302,108);
    map.needsUpdate=true;
  }
  set(null);
  return {map,set};
}

export function plateMap(){
  return texture(1024,256,(ctx,w,h)=>{
    ctx.fillStyle='#25323f';ctx.fillRect(0,0,w,h);
    ctx.fillStyle='#ecf4f8';ctx.font='bold 119px Arial';ctx.fillText('AerODT',60,169);
    ctx.fillStyle='#9ab2c5';ctx.fillRect(553,65,3,125);
    ctx.font='bold 83px monospace';ctx.fillText('WT 01',632,158);
    ctx.fillStyle='#ffbb42';ctx.fillRect(0,h-10,w,10);
    for(const x of [18,w-18])for(const y of [19,h-20])fastener(ctx,x,y,8);
    grain(ctx,w,h,8);
  });
}
