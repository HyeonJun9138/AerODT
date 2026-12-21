const clamp=(x,low,high)=>Math.max(low,Math.min(high,x));

// The four camera images and the model grid both start at the top-left of their atlas.
export function sourcePixels(u,v,width,height,modelSide,cropSide=256){
  const w=width/2,h=height/2;
  const ax=clamp(Math.floor(u*width),0,width-1),ay=clamp(Math.floor(v*height),0,height-1);
  const col=Math.floor(ax/w),row=Math.floor(ay/h),x=ax-col*w,y=ay-row*h;
  const side=Math.min(cropSide,w,h);
  return {cam:2*row+col,x,y,ox:col*w,oy:row*h,w,h,side,
    left:clamp(x-Math.floor(side/2),0,w-side),top:clamp(y-Math.floor(side/2),0,h-side),
    mx:clamp(Math.floor(u*2*modelSide),0,2*modelSide-1),my:clamp(Math.floor(v*2*modelSide),0,2*modelSide-1)};
}

export class SurfacePhotoInspector {
  constructor(canvas,text,toggle,pick){
    const el=id=>document.getElementById(id);
    this.canvas=canvas;this.text=text;this.button=el('surface-inspect');
    this.objectsButton=el('traffic-original');this.objects=el('source-object');this.heading=el('surface-evidence-title');
    this.panel=el('surface-evidence');this.message=el('surface-evidence-state');this.images=el('surface-evidence-images');
    this.overview=el('surface-lens');this.crop=el('surface-crop');this.measurement=el('surface-evidence-measurement');
    this.button.onclick=()=>toggle(!(this.open&&this.kind==='surface'),'surface');
    this.objectsButton.onclick=()=>toggle(!(this.open&&this.kind==='object'),'object');
    canvas.addEventListener('pointerdown',e=>{
      this.tap=this.open&&this.kind==='surface'&&e.isPrimary&&e.button===0?{id:e.pointerId,x:e.clientX,y:e.clientY}:null;
    });
    canvas.addEventListener('pointermove',e=>{
      if(this.tap?.id===e.pointerId&&Math.hypot(e.clientX-this.tap.x,e.clientY-this.tap.y)>5)this.tap=null;
    });
    canvas.addEventListener('pointercancel',()=>{this.tap=null;});
    canvas.addEventListener('pointerup',e=>{
      if(this.tap?.id!==e.pointerId)return;
      this.tap=null;
      const rect=canvas.getBoundingClientRect();
      pick((e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height);
    });
    canvas.addEventListener('keydown',e=>{
      if(!this.open)return;
      const delta={ArrowLeft:[-.06,0],ArrowRight:[.06,0],ArrowUp:[0,-.06],ArrowDown:[0,.06]}[e.key];
      if(e.key==='Escape'){e.preventDefault();const button=this.kind==='object'?this.objectsButton:this.button;toggle(false);button.focus();return;}
      if(this.kind==='object')return;
      if(!delta&&e.key!=='Enter')return;
      e.preventDefault();
      pick(clamp(this.u+(delta?.[0]??0),0,1),clamp(this.v+(delta?.[1]??0),0,1));
    });
  }

  setOpen(value,kind='surface'){
    this.open=value;this.kind=kind;this.panel.hidden=!value;this.images.hidden=true;this.tap=null;
    const object=value&&kind==='object',surface=value&&!object;
    this.heading.textContent=object?this.text('촬영 객체 원본','Street object photo'):this.text('표면의 원본 사진','Source photo');
    this.objects.hidden=!object;
    this.canvas.parentElement.classList.toggle('inspect-photo',value);
    this.canvas.classList.toggle('inspect-photo',surface);this.canvas.tabIndex=value?0:-1;
    this.button.setAttribute('aria-pressed',String(surface));
    this.button.textContent=surface?this.text('실시간 복귀','Resume live view'):this.text('표면 원본 대조','Inspect source photo');
    this.objectsButton.setAttribute('aria-pressed',String(object));
    this.objectsButton.textContent=object?this.text('실시간 복귀','Resume live view'):this.text('촬영 객체 원본','Street object photos');
    this.u=this.v=.5;
    if(object)this.objects.focus({preventScroll:true});
    else if(value)this.canvas.focus({preventScroll:true});
    else{delete this.panel.dataset.frame;delete this.panel.dataset.lens;}
  }

  prompt(frame,found=true){
    this.images.hidden=true;delete this.panel.dataset.lens;
    this.message.textContent=this.text('고정 프레임 ','Frozen frame ')+frame+', '+
      (found?this.text('표면을 클릭하거나 방향키로 선택하세요.','Click a surface or select it with the arrow keys.'):
        this.text('이 위치에서 추정 표면을 찾지 못했습니다. 다른 지점을 선택하세요.','No estimated surface here. Select another point.'));
  }

  show(at,atlas,caption,details,fitObject=false){
    const {ox,oy,w,h,left,top,x,y,side}=at;
    const overview=this.overview.getContext('2d'),preview=this.overview.width;
    overview.drawImage(atlas,ox,oy,w,h,0,0,preview,preview);
    overview.strokeStyle='#ffd16a';overview.lineWidth=2;
    overview.strokeRect(preview*left/w,preview*top/h,preview*side/w,preview*side/h);
    this.crop.width=this.crop.height=side;
    this.crop.parentElement.classList.toggle('fit-object',fitObject);
    this.crop.style.width=fitObject?'min(100%, '+side+'px)':(side/devicePixelRatio)+'px';
    this.crop.style.height=fitObject?'auto':(side/devicePixelRatio)+'px';
    this.crop.nextElementSibling.textContent=fitObject?this.text('촬영 원본, 객체 영역','Original exposure, object region'):
      this.text('원본 화소 1:1','Original pixels 1:1');
    this.crop.getContext('2d').drawImage(atlas,ox+left,oy+top,side,side,0,0,side,side);
    this.crop.setAttribute('aria-label',caption);
    this.message.textContent=caption;this.measurement.textContent=details;
    Object.assign(this.panel.dataset,{lens:String(at.cam),x:String(x),y:String(y)});
    this.images.hidden=false;
  }
}
