import {buildElement} from '../../../../../platform/web/dom_builder.js';

const DWELL_MS=450, REQUEST_GAP_MS=1500, CACHE_LIMIT=256;
const keyOf=({latitude,longitude})=>`${Math.round(latitude/.005)},${Math.round(longitude/.005)}`;
const valid=point=>point&&Number.isFinite(point.latitude)&&Math.abs(point.latitude)<=90&&
  Number.isFinite(point.longitude)&&Math.abs(point.longitude)<=180;

// Presentation only. Coordinates never wait for the network; approximate
// locality names use the same half-kilometre cells as the existing place API.
export class EditorLocationHint {
  constructor({document=globalThis.document,lookup,loadCities,viewport=()=>({width:innerWidth,height:innerHeight}),
    clock=()=>performance.now(),setTimer=globalThis.setTimeout.bind(globalThis),clearTimer=globalThis.clearTimeout.bind(globalThis)}={}) {
    Object.assign(this,{document,lookup,loadCities,viewport,clock,setTimer,clearTimer});
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.place=el('strong',{class:'editor-location-place',text:'주변 지역 확인 중…'});
    this.coordinates=el('span',{class:'editor-location-coordinates'});
    this.root=el('div',{class:'editor-location-hint glass',id:'editor-location-hint',
      'aria-label':'편집 위치와 WGS84 좌표',hidden:''},this.place,this.coordinates);
    document.body.append(this.root);
    this.cache=new Map();this.lastAsk=-Infinity;this.timer=null;this.pending=null;
    this.cityIndex=null;this.cityStatus='loading';
    this.visibility=()=>{if(document.hidden)this.hide();};
    document.addEventListener?.('visibilitychange',this.visibility);
  }
  cached(key) {
    const item=this.cache.get(key);
    if(item&&item.until>this.clock())return item;
    this.cache.delete(key);return null;
  }
  // The city boundaries come when the hint is first wanted. A failed read is tried again the next time it is.
  async askCities() {
    if(this.cityIndex||this.asking||!this.loadCities)return;
    this.asking=true;
    let index=null;
    try{index=await this.loadCities();}catch{/* The place name and the coordinates remain. */}
    this.asking=false;this.setCityIndex(index);
  }
  setCityIndex(index) {
    if(this.destroyed)return;
    this.cityIndex=index;this.cityStatus=index?'ready':'unavailable';
    if(this.point)this.update(this.point,this.screen);
  }
  update(point,screen) {
    if(this.destroyed||this.document.hidden||!valid(point)||!Number.isFinite(screen?.x)||!Number.isFinite(screen?.y)){this.hide();return;}
    if(this.root.hidden)void this.askCities();
    const text=`위도 ${point.latitude.toFixed(6)}°  경도 ${point.longitude.toFixed(6)}°`;
    this.city=this.cityIndex?.lookup(point)??null;
    // Separate neighbouring cities even when the detail cache grid overlaps.
    const key=`${this.city?.id??''}|${keyOf(point)}`;
    const moved=this.coordinates.textContent!==text||this.root.hidden||this.key!==key;
    this.point={latitude:point.latitude,longitude:point.longitude};this.key=key;this.screen=screen;
    this.root.hidden=false;
    if(this.coordinates.textContent!==text)this.coordinates.textContent=text;
    this.paint();
    const {width,height}=this.viewport();
    const w=this.root.offsetWidth||240,h=this.root.offsetHeight||56;
    const x=screen.x+16+w<=width-8?screen.x+16:screen.x-w-16;
    const y=screen.y-h-16>=8?screen.y-h-16:screen.y+20;
    this.root.style.left=`${Math.max(8,Math.min(width-w-8,x))}px`;
    this.root.style.top=`${Math.max(8,Math.min(height-h-8,y))}px`;
    if(moved){this.clearTimer(this.timer);this.timer=null;}
    if(this.timer===null)this.schedule();
  }
  paint() {
    const item=this.cached(this.key);
    const city=this.city?.name??(this.cityStatus==='loading'?'시 확인 중…':this.cityStatus==='ready'?'시 경계 밖':'시 확인 불가');
    const detail=item?(item.name||'동 확인 불가'):'동 확인 중…';
    const text=`${city} - ${detail}`;
    if(this.place.textContent!==text){this.place.textContent=text;this.place.title=`${text}\n시: 저장된 경계 기준\n동, 읍, 면, 리: 주변 지명 조회 결과`;}
  }
  schedule() {
    if(!this.point||this.pending||this.cached(this.key)||this.destroyed||this.document.hidden)return;
    const delay=Math.max(DWELL_MS,REQUEST_GAP_MS-(this.clock()-this.lastAsk));
    this.timer=this.setTimer(()=>{this.timer=null;void this.ask();},delay);
  }
  async ask() {
    if(!this.point||this.pending||this.document.hidden||this.destroyed)return;
    const request={point:this.point,key:this.key,controller:new AbortController()};
    this.pending=request;this.lastAsk=this.clock();
    let name=null;
    try{name=await this.lookup(request.point,request.controller.signal);}catch{/* Coordinates remain available. */}
    if(!request.controller.signal.aborted&&!this.destroyed){
      name=typeof name==='string'&&name.trim()?name.trim():null;
      this.cache.delete(request.key);this.cache.set(request.key,{name,until:this.clock()+(name?1800000:30000)});
      while(this.cache.size>CACHE_LIMIT)this.cache.delete(this.cache.keys().next().value);
      if(this.point&&this.key===request.key)this.paint();
    }
    this.pending=null;
    if(this.point)this.schedule();
  }
  hide() {
    this.root.hidden=true;this.point=null;this.key=null;
    this.clearTimer(this.timer);this.timer=null;this.pending?.controller.abort();
  }
  destroy() {
    this.destroyed=true;this.hide();this.cache.clear();this.root.remove();
    this.document.removeEventListener?.('visibilitychange',this.visibility);
  }
}
