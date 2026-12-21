// How every satellite view draws the Earth and the sky, chosen once for all of them:
// the main map and each page with a globe of its own (orbit design, operations). Kept in
// this browser only. The look itself is visualization/web/space_scene.js;
// this file is the choice, the controls that make it, and the 시각화 button a page puts
// at its globe's top left with the round way back to the first view. The main map shows
// the same controls in its own 시각화 tool (satellite_map_tools.js).
//
// The sun: 'clock' is the view's own time (now on the main map, the run's time on a
// run's page), 'manual' stands it overhead at a point on a small world map, 'off' lights
// the whole Earth evenly with no night side. Clouds, city lights and how bright the
// stars are come with it.
//
// Nothing happens at import: the store reads this browser's setting the first time a
// view asks for it, and the small map is fetched only when the sun is placed by hand.
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';

export const SPACE_VIEW_KEY='aerodt.space.view.v1';
export const SPACE_VIEW_DEFAULTS=Object.freeze({sun:'clock',longitude:127,latitude:0,clouds:true,lights:true,stars:1});
const SUN_MODES=['clock','manual','off'];
export const STAR_PERCENT=Object.freeze({min:40,max:200,step:5});
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const finite=(value,fallback)=>value!==null&&value!==''&&Number.isFinite(Number(value))?Number(value):fallback;

// Same rules as space_scene.js normaliseSpaceView (the page cannot import the engine's
// module path in tests; the two are held together by space_view.test.mjs).
export function normaliseSpaceView(view={}){
  const d=SPACE_VIEW_DEFAULTS;
  const longitude=((finite(view.longitude,d.longitude)+540)%360+360)%360-180;
  return {sun:SUN_MODES.includes(view.sun)?view.sun:d.sun,
    longitude:Math.round(longitude*10)/10,latitude:Math.round(clamp(finite(view.latitude,d.latitude),-90,90)*10)/10,
    clouds:view.clouds===undefined?d.clouds:Boolean(view.clouds),lights:view.lights===undefined?d.lights:Boolean(view.lights),
    stars:Math.round(clamp(finite(view.stars,d.stars),STAR_PERCENT.min/100,STAR_PERCENT.max/100)*100)/100};
}
const sameView=(a,b)=>Object.keys(SPACE_VIEW_DEFAULTS).every(key=>a[key]===b[key]);
function storageOf(storage){
  if(storage!==undefined)return storage;
  try{return globalThis.localStorage??null;}catch{return null;}
}

// One choice shared by every view on the page, and by other tabs through `storage` events.
export class SpaceViewStore{
  constructor({storage,window=globalThis.window}={}){
    this.storage=storageOf(storage);this.window=window;this.listeners=new Set();
    this.value=this.read();
    this.onStorage=event=>{
      if(event?.key!==SPACE_VIEW_KEY)return;
      const next=this.read();
      if(!sameView(next,this.value)){this.value=next;this.emit();}
    };
    this.window?.addEventListener?.('storage',this.onStorage);
  }
  read(){
    try{const raw=this.storage?.getItem(SPACE_VIEW_KEY);return normaliseSpaceView(raw?JSON.parse(raw):{});}
    catch{return {...SPACE_VIEW_DEFAULTS};}
  }
  // `persist:false` while a drag is still moving: the views follow, the browser is
  // written once at the end.
  set(patch,{persist=true}={}){
    const next=normaliseSpaceView({...this.value,...patch});
    const changed=!sameView(next,this.value);
    this.value=next;
    if(persist)try{this.storage?.setItem(SPACE_VIEW_KEY,JSON.stringify(next));}catch{}
    if(changed)this.emit();
    return next;
  }
  // Called at once with the current choice, then on every change.
  subscribe(listener){
    this.listeners.add(listener);
    try{listener(this.value);}catch{}
    return ()=>this.listeners.delete(listener);
  }
  emit(){for(const listener of [...this.listeners])try{listener(this.value);}catch{}}
  destroy(){this.listeners.clear();this.window?.removeEventListener?.('storage',this.onStorage);}
}
let shared=null;
export function spaceViewStore(){return shared??=new SpaceViewStore();}

// ---- the small world map the sun is placed on --------------------------------------
// The Earth as two images, the night this sun makes as an image, and the sun as a mark;
// pressed or dragged to place the sun, with two sliders for the exact place.
const SHADE_W=120,SHADE_H=60;
const RAD=Math.PI/180;
// Where a place sits on the map, as fractions of its width and height, and back.
export const mapPoint=(longitude,latitude)=>({x:(longitude+180)/360,y:(90-latitude)/180});
export const mapPlace=(x,y)=>({longitude:clamp(x,0,1)*360-180,latitude:90-clamp(y,0,1)*180});
// How dark each place is with the sun overhead at (longitude, latitude): 0 by day, up to
// `depth` at night, with a soft band at the terminator.
export function nightShade(longitude,latitude,place,depth=.62){
  const sx=Math.cos(latitude*RAD)*Math.cos(longitude*RAD),sy=Math.cos(latitude*RAD)*Math.sin(longitude*RAD),sz=Math.sin(latitude*RAD);
  const px=Math.cos(place.latitude*RAD)*Math.cos(place.longitude*RAD),py=Math.cos(place.latitude*RAD)*Math.sin(place.longitude*RAD),pz=Math.sin(place.latitude*RAD);
  const cosine=sx*px+sy*py+sz*pz,t=clamp((.08-cosine)/.2,0,1);
  return depth*t*t*(3-2*t);
}
// The two level-0 tiles of this month's built Earth (west and east halves), or nothing.
export async function mapTileUrls(fetchImpl=globalThis.fetch){
  try{
    const response=await fetchImpl('/space-assets/manifest.json',{cache:'no-store'});
    if(!response.ok)return null;
    const manifest=await response.json();
    const months=manifest?.day?.months??{},month=String(new Date().getUTCMonth()+1).padStart(2,'0');
    const chosen=months[month]??Object.values(months)[0];
    if(!chosen?.tiles)return null;
    const version=manifest.built?`?v=${encodeURIComponent(manifest.built)}`:'';
    return [0,1].map(x=>'/space-assets/'+chosen.tiles.replace('{z}','0').replace('{x}',String(x)).replace('{y}','0')+version);
  }catch{return null;}
}

const SUN_CHOICES=Object.freeze({manual:'직접',off:'끄기'});
// What each choice does is said on hover, not in a line of small print under the choices.
const sunTitle=(mode,clock)=>({clock:`${clock==='지금'?'지금 시각':clock}의 해 위치`,manual:'작은 지도에서 해 직접 배치',
  off:'밤 없이 지구 전체를 고르게 밝힘'})[mode];
const degrees=(value,positive,negative)=>{const whole=Math.round(value);return `${Math.abs(whole)}°${whole===0?'':whole>0?positive:negative}`;};
export const placeText=({longitude,latitude})=>`${degrees(latitude,'N','S')}, ${degrees(longitude,'E','W')}`;

// The controls. `clock` names the view's own time ('지금', '실행 시각'). `currentSun()`
// answers where the sun stands now, so placing it by hand starts there; `viewCenter()`
// where the view is looking. `placeNames`, when given, is the page's own place-name
// switch, shown here as one of the toggles.
export class SpaceViewControls{
  constructor({document,host,store=spaceViewStore(),clock='지금',currentSun=()=>null,viewCenter=null,placeNames=null,
    loadMap=()=>mapTileUrls()}={}){
    Object.assign(this,{document,host,store,clock,currentSun,viewCenter,placeNames,loadMap});
    this.map=undefined;this.destroyed=false;this.shaded=null;this.dragging=null;
    this.build();
    this.unsubscribe=store.subscribe(view=>this.paint(view));
    if(placeNames&&globalThis.MutationObserver){
      this.placeWatch=new MutationObserver(()=>this.paint(this.store.value));
      this.placeWatch.observe(placeNames,{attributes:true,attributeFilter:['aria-pressed','hidden']});
    }
  }
  el(tag,props,...children){return buildElement(this.document,tag,props,...children);}
  build(){
    const el=this.el.bind(this);
    const labels={clock:this.clock,...SUN_CHOICES};
    this.sunButtons=SUN_MODES.map(mode=>el('button',{type:'button',role:'radio','data-sun':mode,text:labels[mode],title:sunTitle(mode,this.clock),
      onclick:()=>this.chooseSun(mode),onkeydown:event=>this.stepSun(event)}));
    // The map: the Earth, the night this sun makes, where a press would put the sun, the sun.
    this.earth=[0,1].map(half=>el('img',{class:'space-sun__earth','data-half':String(half),alt:'',draggable:'false'}));
    this.night=el('img',{class:'space-sun__night',alt:'',draggable:'false'});
    this.ghost=el('span',{class:'space-sun__ghost','aria-hidden':'true',hidden:''});
    this.sunMark=el('span',{class:'space-sun__sun','aria-hidden':'true'});
    this.mapBox=el('div',{class:'space-sun__map'},...this.earth,this.night,this.ghost,this.sunMark);
    this.mapBox.onpointerdown=event=>this.pointer(event,'down');
    this.mapBox.onpointermove=event=>this.pointer(event,'move');
    this.mapBox.onpointerup=this.mapBox.onpointercancel=event=>this.pointer(event,'up');
    this.mapBox.onpointerleave=()=>{if(!this.dragging)this.ghost.hidden=true;};
    const slider=(key,label,min,max)=>{
      const input=el('input',{type:'range',min:String(min),max:String(max),step:'1','aria-label':`해 ${label}`,'data-axis':key});
      // The views follow the thumb; the choice is written once it is let go.
      input.oninput=()=>this.store.set({sun:'manual',[key]:Number(input.value)},{persist:false});
      input.onchange=()=>this.store.set({sun:'manual',[key]:Number(input.value)});
      const value=el('output',{class:'space-view__value'});
      return {input,value,row:el('div',{class:'scene-row space-sun__axis'},el('span',{class:'scene-row-label',text:label}),input,value)};
    };
    this.axes={longitude:slider('longitude','경도',-180,180),latitude:slider('latitude','위도',-90,90)};
    this.centerButton=this.viewCenter?el('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--quiet space-sun__center',text:'화면 중심에 두기',
      title:'보고 있는 곳 위에 해 배치',onclick:()=>this.toCenter()}):null;
    this.pad=el('div',{class:'space-sun',hidden:''},this.mapBox,this.axes.longitude.row,this.axes.latitude.row,this.centerButton);
    const toggle=(label,key,title)=>el('button',{type:'button',class:'map-background-toggle','data-look':key,'aria-pressed':'true',title,
      onclick:()=>this.store.set({[key]:!this.store.value[key]})},el('span',{text:label}),el('i',{'aria-hidden':'true'}));
    this.toggles=[toggle('구름','clouds','구름과 그 그림자'),toggle('도시 불빛','lights','밤 쪽의 도시 불빛')];
    if(this.placeNames){
      this.namesToggle=el('button',{type:'button',class:'map-background-toggle','data-look':'names','aria-pressed':'true',title:'지역 이름',
        onclick:()=>this.placeNames.click()},el('span',{text:'지역 이름'}),el('i',{'aria-hidden':'true'}));
      this.toggles.push(this.namesToggle);
    }
    this.stars=el('input',{type:'range',min:String(STAR_PERCENT.min),max:String(STAR_PERCENT.max),step:String(STAR_PERCENT.step),'aria-label':'별 밝기','data-axis':'stars'});
    // Preview while dragging and persist the shared setting on release.
    this.stars.oninput=()=>this.store.set({stars:Number(this.stars.value)/100},{persist:false});
    this.stars.onchange=()=>this.store.set({stars:Number(this.stars.value)/100});
    this.starsValue=el('output',{class:'space-view__value'});
    this.root=el('div',{class:'space-view'},
      el('div',{class:'scene-row'},el('span',{class:'scene-row-label',text:'태양'}),
        el('div',{class:'scene-choices',role:'radiogroup','aria-label':'태양'},...this.sunButtons)),
      this.pad,
      el('div',{class:'space-view__toggles'},...this.toggles),
      el('div',{class:'scene-row space-view__stars'},el('span',{class:'scene-row-label',text:'별 밝기'}),this.stars,this.starsValue));
    this.host.append(this.root);
  }
  chooseSun(mode){
    const view=this.store.value;
    if(mode==='manual'&&view.sun!=='manual'){
      // Placing the sun starts where it stands now, so the light does not jump.
      let now=null;try{now=this.currentSun?.();}catch{}
      this.store.set({sun:'manual',...(now&&Number.isFinite(now.longitude)?{longitude:now.longitude,latitude:now.latitude}:{})});
      return;
    }
    this.store.set({sun:mode});
  }
  stepSun(event){
    const move={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(!move)return;
    event.preventDefault?.();
    const next=SUN_MODES[(SUN_MODES.indexOf(this.store.value.sun)+move+SUN_MODES.length)%SUN_MODES.length];
    this.chooseSun(next);
    this.sunButtons.find(button=>button.getAttribute('data-sun')===next)?.focus?.();
  }
  // A press puts the sun there and a drag carries it; the choice is written on release.
  // Before a press, a faint mark shows where it would go.
  pointer(event,phase){
    const box=this.mapBox.getBoundingClientRect?.();
    if(!box?.width||!box?.height)return;
    const place=mapPlace((event.clientX-box.left)/box.width,(event.clientY-box.top)/box.height);
    if(phase==='down'){
      if(event.button!==undefined&&event.button!==0)return;
      this.dragging=event.pointerId??true;this.mapBox.setPointerCapture?.(event.pointerId);
      event.preventDefault?.();
    }
    if(!this.dragging){
      const {x,y}=mapPoint(place.longitude,place.latitude);
      this.ghost.setAttribute('style',`left:${(x*100).toFixed(2)}%;top:${(y*100).toFixed(2)}%`);this.ghost.hidden=false;
      return;
    }
    const done=phase==='up';
    this.store.set({sun:'manual',...place},{persist:done});
    if(done){this.mapBox.releasePointerCapture?.(event.pointerId);this.dragging=null;}
    this.ghost.hidden=true;
  }
  toCenter(){
    let center=null;try{center=this.viewCenter?.();}catch{}
    if(center&&Number.isFinite(center.longitude))this.store.set({sun:'manual',longitude:center.longitude,latitude:center.latitude});
  }
  paint(view){
    if(this.destroyed)return;
    for(const button of this.sunButtons){
      const chosen=button.getAttribute('data-sun')===view.sun;
      button.setAttribute('aria-checked',String(chosen));button.setAttribute('tabindex',chosen?'0':'-1');
    }
    const manual=view.sun==='manual';
    this.pad.hidden=!manual;
    if(manual)this.paintMap(view);
    for(const button of this.toggles){
      const key=button.getAttribute('data-look');
      const on=key==='names'?this.placeNames?.getAttribute('aria-pressed')==='true':Boolean(view[key]);
      button.setAttribute('aria-pressed',String(on));
      // The night side's lights mean nothing with no sun to make a night.
      if(key==='lights')button.disabled=view.sun==='off';
    }
    if(this.namesToggle)this.namesToggle.hidden=Boolean(this.placeNames?.hidden);
    const percent=String(Math.round(view.stars*100));
    if(this.document.activeElement!==this.stars)this.stars.value=percent;
    this.starsValue.textContent=`${percent}%`;
  }
  paintMap(view){
    if(this.map===undefined){
      this.map=null;
      void Promise.resolve().then(()=>this.loadMap()).then(urls=>{
        if(this.destroyed||!urls)return;
        this.map=urls;this.earth.forEach((image,half)=>image.setAttribute('src',urls[half]));
      }).catch(()=>{});
    }
    const {x,y}=mapPoint(view.longitude,view.latitude);
    this.sunMark.setAttribute('style',`left:${(x*100).toFixed(2)}%;top:${(y*100).toFixed(2)}%`);
    this.mapBox.setAttribute('title',`해가 머리 위에 있는 곳 ${placeText(view)}, 누르거나 끌어 이동`);
    for(const key of ['longitude','latitude']){
      const axis=this.axes[key];
      if(this.document.activeElement!==axis.input)axis.input.value=String(Math.round(view[key]));
      axis.value.textContent=key==='longitude'?degrees(view.longitude,'E','W'):degrees(view.latitude,'N','S');
    }
    // The night as an image; worked out again only when the sun moved.
    const at=`${view.longitude},${view.latitude}`;
    if(this.shaded!==at){
      this.shaded=at;
      const shade=this.shadeCanvas??=this.document.createElement('canvas');
      shade.width=SHADE_W;shade.height=SHADE_H;
      const g=shade.getContext?.('2d');
      if(g?.createImageData&&shade.toDataURL){
        const image=g.createImageData(SHADE_W,SHADE_H);
        for(let j=0;j<SHADE_H;j++)for(let i=0;i<SHADE_W;i++){
          const place={longitude:(i+.5)/SHADE_W*360-180,latitude:90-(j+.5)/SHADE_H*180};
          const k=(j*SHADE_W+i)*4;image.data[k]=2;image.data[k+1]=6;image.data[k+2]=18;
          image.data[k+3]=Math.round(255*nightShade(view.longitude,view.latitude,place));
        }
        g.putImageData(image,0,0);
        this.night.setAttribute('src',shade.toDataURL('image/png'));
      }
    }
  }
  destroy(){
    if(this.destroyed)return;
    this.destroyed=true;this.unsubscribe?.();this.placeWatch?.disconnect();
    this.root?.remove();
  }
}

// The stylesheet, added once to the page that shows any of these controls.
export function ensureSpaceViewStyle(document,href=new URL('./space_view.css',import.meta.url).href){
  if(!document?.head||document.querySelector?.('link[data-space-view-style]'))return;
  document.head.append(buildElement(document,'link',{rel:'stylesheet',href,'data-space-view-style':''}));
}

// The globe's way back to its first, whole-Earth view: a round icon beside 시각화, the sign a
// map uses for "back to where it was" (2026-11-19 user request, in place of a 처음 시점 label).
export function recenterButton(document,{onclick=()=>{},label='지구 전체가 보이는 처음 시점으로'}={}){
  ensureSpaceViewStyle(document);
  return buildElement(document,'button',{type:'button',class:'adt-btn adt-btn--s adt-icon-btn space-view-recenter','aria-label':label,title:label,onclick},
    iconNode(document,'locate',{size:17}));
}

// A run's page with a globe of its own (OrbitScene): the same look, and its 시각화 tool
// as a button at the globe's top left, opening the same controls under a heading.
// `scene()` answers the page's current OrbitScene; `attach(scene)` is called whenever
// the page opens one.
export function spaceSceneTools({document,scene:currentScene=()=>null,clock='실행 시각',align='start',store=spaceViewStore()}){
  ensureSpaceViewStyle(document);
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const body=el('div',{class:'space-view-pop__body'});
  const closeButton=el('button',{type:'button','aria-label':'시각화 닫기',title:'닫기'},iconNode(document,'close',{size:16}));
  const panel=el('div',{class:'space-view-pop',role:'dialog','aria-label':'시각화','data-align':align,hidden:''},
    el('div',{class:'space-tools-heading'},el('h2',{text:'시각화'}),closeButton),body);
  const button=el('button',{type:'button',class:'adt-btn adt-btn--s space-view-button','aria-expanded':'false','aria-haspopup':'dialog'},
    el('span',{text:'시각화'}),iconNode(document,'down',{size:13,className:'space-tools-chevron'}));
  const anchor=el('span',{class:'space-view-anchor'},button,panel);
  let controls=null,off=null;
  // A press anywhere else closes the sheet; listened for only while it is open.
  const onDown=event=>{if(!anchor.contains(event.target))close();};
  const close=()=>{
    panel.hidden=true;button.setAttribute('aria-expanded','false');
    document.removeEventListener?.('pointerdown',onDown,true);
  };
  const open=()=>{
    panel.hidden=false;button.setAttribute('aria-expanded','true');
    document.addEventListener?.('pointerdown',onDown,true);
    controls??=new SpaceViewControls({document,host:body,store,clock,
      currentSun:()=>currentScene()?.subsolar?.()??null,viewCenter:()=>currentScene()?.viewCenter?.()??null});
  };
  button.onclick=()=>{if(panel.hidden)open();else close();};
  closeButton.onclick=()=>{close();button.focus?.();};
  panel.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation?.();close();button.focus?.();}};
  return {
    anchor,button,panel,
    attach(scene){off?.();off=scene?store.subscribe(view=>scene.setSpaceView?.(view)):null;},
    detach(){off?.();off=null;close();},
    destroy(){this.detach();controls?.destroy();controls=null;anchor.remove();},
  };
}
