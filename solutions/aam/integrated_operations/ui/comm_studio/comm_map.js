import {KOREA,ContextTiles} from './national_context.js';
import {propagationFrame} from './link_replay.js';
import {linkMargin} from './comm_design.js';
import {CLASS_PAINT} from './class_paint.js';

// A north-up map with a movable camera and a geographically fixed analysis grid.
const metricM = 111320;
const finite = Number.isFinite;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export const isYeouido = id => id === 'yeouido' || id === 'yeouido_island';
// The opening camera frames the island, river and the opposite banks.
const yeouidoOverview = [126.900,37.511,126.953,37.547];
export function mapFrame(bounds, width, height, zoom = 1, center, fitScale) {
  const [west, south, east, north] = bounds;
  const cos = Math.cos((north + south) * Math.PI / 360);
  const metresX = (east - west) * metricM * cos;
  const metresY = (north - south) * metricM;
  const scale = (fitScale ?? Math.min(Math.max(1, width - 52) / metresX, Math.max(1, height - 40) / metresY)) * zoom;
  const [cx, cy] = center || [(east + west) / 2, (north + south) / 2];
  return {scale, xy: ([lon, lat]) => [width / 2 + (lon - cx) * metricM * cos * scale,
    height / 2 - (lat - cy) * metricM * scale], geo: ([x, y], clip = true) => {
    const lon = cx + (x - width / 2) / (scale * metricM * cos);
    const lat = cy - (y - height / 2) / (scale * metricM);
    return clip && (lon < west || lon > east || lat < south || lat > north) ? null : [lon, lat];
  }};
}

// What can be painted: how much the link has to spare, how strong it arrives, whether the two see each other.
export const LAYERS=Object.freeze([{id:'margin',label:'링크 여유'},{id:'rx',label:'수신 세기'},{id:'los',label:'가시선'}]);
const STEP={margin:10,rx:15};
export function categoryFor(cell, layer, settings) {
  if (!cell || typeof cell.covered !== 'boolean') return 'unknown';
  if (layer === 'los') return cell.los === true ? 'clear' : cell.los === false ? 'blocked' : 'unknown';
  const value = layer === 'rx' ? cell.rx_dbm - settings.sensitivity_dbm : linkMargin(cell, settings);
  if (!finite(value)) return 'unknown';
  const step = STEP[layer];
  return value < 0 ? 'cut' : value < step ? 'low' : value < 2 * step ? 'good' : 'strong';
}
// The classes of a layer, the best first.
export function schemeFor(layer, settings) {
  const none = {id:'unknown',label:'자료 없음'};
  if (layer === 'los') return [{id:'clear',label:'있음'},{id:'blocked',label:'막힘'},none];
  const step = STEP[layer], from = layer === 'rx' ? settings.sensitivity_dbm ?? -100 : 0, unit = layer === 'rx' ? ' dBm' : ' dB';
  return [{id:'strong',label:(from + 2 * step) + unit + ' 이상'},{id:'good',label:(from + step) + unit + ' 이상'},
    {id:'low',label:from + unit + ' 이상'},{id:'cut',label:'끊김'},none];
}

function palette(studio) {
  const style = studio.window?.getComputedStyle?.(studio.root);
  const color = name => style.getPropertyValue('--adt-color-' + name).trim();
  const result = {};
  for (const tone of ['ok','caution','danger','idle']) result[tone] = color('status-' + tone);
  return {...result, bg:color('bg'), surface:color('surface-overlay-solid'), ink:color('text-1'),
    text:color('text-3'), accent:color('accent'), white:color('on-accent'), line:color('border-strong')};
}
function strokeLine(ctx, coords, project, close = false) {
  if (!coords?.length) return;
  const first = project(coords[0]);ctx.moveTo(...first);
  for (let i = 1; i < coords.length; i++) ctx.lineTo(...project(coords[i]));
  if (close) ctx.closePath();
}

function reliefBitmap(document, area, p, terrain, buildings) {
  const {cols, rows, terrain_m: dem, building_m: roofs} = area;
  const stamp = document.createElement('canvas');stamp.width = cols;stamp.height = rows;
  const ctx = stamp.getContext('2d');
  const elevations = dem.filter(finite);
  let low = Infinity, high = -Infinity;
  for (const h of elevations) {low = Math.min(low, h);high = Math.max(high, h);}
  const step = Math.max(1, (high - low) / 40);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x, z = dem[i];
      if (terrain && finite(z)) {
        // Light from the north west: a slope that faces away is darker.
        const slope = (dem[i + 1] ?? z) - (dem[i - 1] ?? z) + (dem[i + cols] ?? z) - (dem[i - cols] ?? z);
        const shade = clamp(-slope / step * .05, 0, .5);
        if (shade > .02) {ctx.fillStyle = p.ink;ctx.globalAlpha = shade;ctx.fillRect(x,y,1,1);}
      }
      if (buildings && !area.outlines?.length && (roofs[i] > 0 || roofs[i] === null)) {
        ctx.globalAlpha = roofs[i] === null ? .22 : clamp(.24 + roofs[i]/150, .24, .82);
        ctx.fillStyle = p.text;ctx.fillRect(x,y,1,1);
      }
    }
  }
  return stamp;
}
function rfBitmap(document, result, layer, settings) {
  const stamp = document.createElement('canvas');stamp.width = result.cols;stamp.height = result.rows;
  const ctx = stamp.getContext('2d');
  result.cells.forEach((cell,i) => {
    const id = categoryFor(cell, layer, settings);
    if (id === 'unknown') return;
    ctx.fillStyle = CLASS_PAINT[id];ctx.fillRect(i % result.cols,Math.floor(i / result.cols),1,1);
  });
  return stamp;
}

export class CommMap {
  constructor(studio, canvas) {
    this.s = studio;this.canvas = canvas;this.zoom = 1;this.center = null;
    this.painted=true;
    this.touches = new Map();this.tiles=new ContextTiles(studio,()=>this.draw());
    this.drag = null;this.terrain = true;this.buildings = true;this.layer = 'margin';
    canvas.onpointerdown = e => this.pointerDown(e);canvas.onpointermove = e => this.pointerMove(e);
    canvas.onpointerup = e => this.pointerUp(e);canvas.onpointercancel = e => {this.endGesture(e);this.drag=null;this.draw();};
    canvas.onwheel = e => {
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?160:1);
      this.zoomBy(Math.exp(clamp(-delta*.0025,-.7,.7)),this.pixel(e));
    };
    canvas.onkeydown = e => {
      if (e.ctrlKey || e.metaKey) return;
      if (e.key === 'Enter' && this.s.tool !== 'select') {this.s.setTool('select');return;}
      if (e.key === '+' || e.key === '=') this.zoomBy(1.25);
      else if (e.key === '-') this.zoomBy(.8);
      else if (e.key === '0') this.s.fit();
      else if (this.frame && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const dx=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0;
        const dy=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0;
        this.setCenter(this.frame.geo([this.w/2+dx*this.w*.2,this.h/2+dy*this.h*.2],false));this.draw();
      }
    };
  }
  invalidate() {this.relief = null;this.rf = null;}
  fit(bounds) {
    const {clientWidth:w,clientHeight:h}=this.canvas;
    this.fitScale=w&&h?mapFrame(this.focusBounds(),w,h).scale:undefined;
    this.zoom=1;this.center=null;
    if(bounds) {
      // Into the part of the stage that no panel, card or strip covers.
      const {top=0,right=0,bottom=0,left=0}=w&&h?this.s.insets?.()??{}:{},free=[Math.max(120,w-left-right),Math.max(120,h-top-bottom)];
      const [west,south,east,north]=bounds,at=[(west+east)/2,(south+north)/2];
      this.center=at;
      if(w&&h){
        this.zoom=clamp(mapFrame(bounds,...free).scale/this.fitScale,this.minZoomAt(w,h),12);
        const f=mapFrame(this.focusBounds(),w,h,this.zoom,at,this.fitScale);
        this.setCenter(f.geo([w/2+(right-left)/2,h/2+(bottom-top)/2],false));
      } else {
        const [a,b,c,d]=this.focusBounds();this.zoom=Math.min((c-a)/(east-west),(d-b)/(north-south));
      }
    }
    this.draw();this.s.viewMoved?.();
  }
  fitOpeningView() {
    this.fit(this.homeBounds||yeouidoOverview);
  }
  country() {return this.s.geography?.bounds||KOREA;}
  focusBounds() {return this.referenceBounds||this.s.area?.bounds||yeouidoOverview;}
  visibleBounds() {
    if(!this.frame)return null;
    const [left,top]=this.frame.geo([0,0],false),[right,bottom]=this.frame.geo([this.w,this.h],false);
    const [w,s,e,n]=this.country();
    return [Math.max(w,left),Math.max(s,bottom),Math.min(e,right),Math.min(n,top)];
  }
  centerPoint() {return this.frame?.geo([this.w/2,this.h/2],false)||[(yeouidoOverview[0]+yeouidoOverview[2])/2,(yeouidoOverview[1]+yeouidoOverview[3])/2];}
  baseScale() {return this.fitScale??mapFrame(this.focusBounds(),this.w,this.h).scale;}
  minZoomAt(w,h) {return mapFrame(this.country(),w,h).scale/this.baseScale();}
  minZoom() {return this.minZoomAt(this.w,this.h);}
  fitCountry() {
    const [w,s,e,n]=this.country();
    this.zoom=this.minZoom();this.center=[(w+e)/2,(s+n)/2];this.draw();this.s.viewMoved?.();
  }
  focusLink(model) {
    if(!this.frame||!this.s.area)return;
    const vertices=[model.direct,...model.reflections].flatMap(p=>p.points);
    const west=Math.min(...vertices.map(p=>p[0])),east=Math.max(...vertices.map(p=>p[0]));
    const south=Math.min(...vertices.map(p=>p[1])),north=Math.max(...vertices.map(p=>p[1]));
    const cx=(west+east)/2,cy=(north+south)/2;
    const fitted=mapFrame([Math.min(cx-.001,west),Math.min(cy-.001,south),
      Math.max(cx+.001,east),Math.max(cy+.001,north)],this.w,this.h);
    this.zoom=clamp(fitted.scale*.74/this.baseScale(),this.minZoom(),12);
    this.setCenter([cx,cy]);this.draw();this.s.viewMoved?.();
  }
  zoomBy(factor, pixel) {
    if (!this.frame) return;
    const anchor = pixel && this.frame.geo(pixel,false);
    this.zoom = clamp(this.zoom * factor, this.minZoom(), 12);
    if (anchor) {
      const f = this.makeFrame(), next = f.geo(pixel,false), current = f.geo([this.w/2,this.h/2],false);
      this.setCenter([current[0]+anchor[0]-next[0],current[1]+anchor[1]-next[1]]);
    }
    this.draw();this.s.viewMoved?.();
  }
  makeFrame() {return mapFrame(this.focusBounds(),this.w,this.h,this.zoom,this.center,this.fitScale);}
  setCenter([x,y]) {
    const [w,s,e,n]=this.country();
    this.center=[clamp(x,w,e),clamp(y,s,n)];
  }
  endGesture(e) {
    if(e.pointerType==='touch')this.touches.delete(e.pointerId);
    const last=this.pinching;
    if(!this.touches.size)this.pinching=false;
    return last;
  }
  pixel(e) {const box = this.canvas.getBoundingClientRect();return [e.clientX-box.left,e.clientY-box.top];}
  pointerDown(e) {
    if (e.button !== 0 || !this.frame) return;
    const pixel = this.pixel(e);
    if(e.pointerType==='touch') {
      this.touches.set(e.pointerId,pixel);
      if(this.touches.size>1)this.pinching=true;
    }
    this.canvas.setPointerCapture?.(e.pointerId);
    if(this.pinching){this.drag=null;return;}
    const site = this.s.tool==='select' && this.s.sites.findLast(s => {
      const [x,y] = this.frame.xy([s.lon,s.lat]);return Math.hypot(x-pixel[0],y-pixel[1]) < (e.pointerType==='touch'?26:16);
    });
    this.drag = {id:e.pointerId,start:pixel,frame:this.frame,site,point:null,moved:false};
  }
  pointerMove(e) {
    if (!this.frame) return;
    const pixel = this.pixel(e), point = this.frame.geo(pixel,false), drag = this.drag;
    if(this.pinching && this.touches.has(e.pointerId)) {
      const before=[...this.touches.values()].slice(0,2);
      this.touches.set(e.pointerId,pixel);
      if(before.length===2) {
        const after=[...this.touches.values()].slice(0,2);
        const mid=([a,b])=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
        const distance=([a,b])=>Math.max(6,Math.hypot(a[0]-b[0],a[1]-b[1]));
        const anchor=this.frame.geo(mid(before),false);
        this.zoom=clamp(this.zoom*distance(after)/distance(before),this.minZoom(),12);
        const f=this.makeFrame(), next=f.geo(mid(after),false), center=f.geo([this.w/2,this.h/2],false);
        this.setCenter([center[0]+anchor[0]-next[0],center[1]+anchor[1]-next[1]]);this.draw();
      }
      return;
    }
    if(this.touches.has(e.pointerId))this.touches.set(e.pointerId,pixel);
    if (!drag || drag.id !== e.pointerId) return;
    if (Math.hypot(pixel[0]-drag.start[0],pixel[1]-drag.start[1]) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.site) {
      const [w,s,east,n]=this.country();
      drag.point=[clamp(point[0],w,east),clamp(point[1],s,n)];this.s.selected=drag.site.id;
      this.s.editSite(drag.site.id,{lon:drag.point[0],lat:drag.point[1]},{live:true});
    } else {
      const a = drag.frame.geo(drag.start,false), b = drag.frame.geo(pixel,false);
      const center = drag.frame.geo([this.w/2,this.h/2],false);
      this.setCenter([center[0]+a[0]-b[0],center[1]+a[1]-b[1]]);this.draw();
    }
  }
  pointerUp(e) {
    if(this.endGesture(e))return;
    const drag = this.drag;if (!drag || drag.id !== e.pointerId) return;
    const point=this.frame.geo(this.pixel(e),false),[w,s,east,n]=this.country();this.drag = null;
    const onMap=point[0]>=w&&point[0]<=east&&point[1]>=s&&point[1]<=n;
    if (drag.site) {
      if (drag.moved && drag.point) this.s.editSite(drag.site.id,{lon:drag.point[0],lat:drag.point[1]},{panel:false});
      this.s.pickSite(drag.site.id);
    } else if (drag.moved) this.s.viewMoved?.();
    else if (onMap) {
      if (this.s.tool === 'add') this.s.addSite(point);
      else if (this.s.tool === 'route') this.s.appendRoute(point);
      else this.s.pickProbe(point);
    }
    this.draw();
  }
  draw() {
    const s = this.s, ctx = this.canvas.getContext?.('2d');
    if (!s.active || !ctx || !this.canvas.clientWidth || !this.canvas.clientHeight) return;
    const dpr = Math.min(s.window.devicePixelRatio || 1,2), w = this.w = this.canvas.clientWidth, h = this.h = this.canvas.clientHeight;
    this.fitScale??=mapFrame(this.focusBounds(),w,h).scale;
    if (this.canvas.width !== Math.round(w*dpr) || this.canvas.height !== Math.round(h*dpr)) {
      this.canvas.width = Math.round(w*dpr);this.canvas.height = Math.round(h*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const p = palette(s), f = this.frame = this.makeFrame(), project = f.xy;
    this.canvas.dataset.mapScale=String(f.scale);
    this.paintScale(f);
    this.drawContext(ctx,p,f,w,h);
    if(s.view==='globe')return;
    if(s.area)this.drawOverlay(ctx,p,f,w,h,dpr);
    this.drawLinks(ctx,p,project,w,h);
  }
  drawOverlay(ctx,p,f,w,h,dpr) {
    const s=this.s,project=f.xy;
    const [west,south,east,north] = s.area.bounds, [left,top] = project([west,north]), [right,bottom] = project([east,south]);
    if(left>w || top>h || right<0 || bottom<0)return;
    const W = right-left, H = bottom-top;
    ctx.save();ctx.beginPath();ctx.rect(left,top,W,H);ctx.clip();
    if (!this.relief) {
      this.relief = reliefBitmap(s.document,s.area,p,this.terrain,this.buildings);
      this.baseCache=null;
      this.landmarks=(s.area.outlines||[]).filter(b=>b.name && finite(b.height_m) && b.rings?.[0]?.length)
        .sort((a,b)=>b.height_m-a.height_m).slice(0,32).map(b=>{
          const ring=b.rings[0],center=ring.reduce(([x,y],[lon,lat])=>[x+lon,y+lat],[0,0]);
          return {name:b.name,point:[center[0]/ring.length,center[1]/ring.length]};
        });
    }
    // Both grids are sampled at nodes, including the east and south bounds. Their edge pixels are half cells.
    const bitmap=(ctx,image) => {
      const dx=W/(image.width-1), dy=H/(image.height-1);
      ctx.drawImage(image,left-dx/2,top-dy/2,W+dx,H+dy);
    };
    const key=[left,top,W,H,w,h,dpr].join('/');
    if(!this.baseCache || key!==this.baseCache.key) {
      const base=s.document.createElement('canvas');base.width=this.canvas.width;base.height=this.canvas.height;
      const under=base.getContext('2d');under.scale(dpr,dpr);bitmap(under,this.relief);
      this.drawFeatures(under,p,project);
      this.baseCache={key,canvas:base};
    }
    if(this.terrain||this.buildings) {
      ctx.globalAlpha=.5;ctx.drawImage(this.baseCache.canvas,0,0,w,h);
    }
    if(this.painted&&s.result?.cells?.length) {
      this.rf??={whole:rfBitmap(s.document,s.result,this.layer,s.settings),fine:s.fine?.cells?.length?rfBitmap(s.document,s.fine,this.layer,s.settings):null};
      const place=(image,bounds)=>{
        const [x,y]=project([bounds[0],bounds[3]]),[x2,y2]=project([bounds[2],bounds[1]]),dx=(x2-x)/(image.width-1),dy=(y2-y)/(image.height-1);
        return [x-dx/2,y-dy/2,x2-x+dx,y2-y+dy];
      };
      // What is being worked out again stands paler until its answer is in.
      ctx.globalAlpha=s.stale&&!s.origin?.32:.62;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
      const fine=this.rf.fine&&place(this.rf.fine,s.fine.bounds);
      ctx.save();
      if(fine){ctx.beginPath();ctx.rect(left,top,W,H);ctx.rect(...fine);ctx.clip('evenodd');}
      ctx.drawImage(this.rf.whole,...place(this.rf.whole,s.result.bounds??s.area.bounds));
      ctx.restore();
      if(fine)ctx.drawImage(this.rf.fine,...fine);
    }
    ctx.globalAlpha=1;
    if(this.buildings) this.drawLabels(ctx,p,project,w,h);
    ctx.restore();
    // Where the calculation ends.
    ctx.save();ctx.strokeStyle=p.text;ctx.globalAlpha=.55;ctx.lineWidth=1;ctx.setLineDash([5,5]);ctx.strokeRect(left,top,W,H);ctx.restore();
  }
  drawLinks(ctx,p,project,w,h) {
    const s=this.s;
    ctx.save();
    if (s.settings.route?.length) {
      ctx.beginPath();strokeLine(ctx,s.settings.route,project);ctx.strokeStyle=p.surface;ctx.lineWidth=4;ctx.stroke();
      ctx.strokeStyle=p.accent;ctx.lineWidth=2.5;ctx.stroke();
      for (const point of s.settings.route) {const [x,y]=project(point);ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fillStyle=p.accent;ctx.fill();}
    }
    const probe = s.settings.probe;
    if(!s.stale&&s.replay)this.drawPaths(ctx,p,project,s.replay,s.replayTravel);
    for (const site of s.sites) {
      const [x,y]=project([site.lon,site.lat]);
      if(x>=-20&&x<=w+20&&y>=-20&&y<=h+20)this.siteMark(ctx,site,p,project,w);
    }
    if (probe) {
      const [x,y] = project(probe);ctx.strokeStyle=p.ink;ctx.fillStyle=p.surface;ctx.lineWidth=2;
      ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fill();ctx.stroke();
      ctx.beginPath();ctx.moveTo(x-10,y);ctx.lineTo(x-4,y);ctx.moveTo(x+4,y);ctx.lineTo(x+10,y);
      ctx.moveTo(x,y-10);ctx.lineTo(x,y-4);ctx.moveTo(x,y+4);ctx.lineTo(x,y+10);ctx.stroke();
    }
    ctx.restore();
  }
  paintScale(f) {
    const s=this.s;
    const distance = [1,2,5,10,20,50,100,200,500,1000,2000,5000,10000,20000,50000,100000,200000].filter(m => m*f.scale <= 85).at(-1) || 1;
    s.scaleLine.style.width = Math.max(1,distance*f.scale) + 'px';
    s.scaleValue.textContent = distance >= 1000 ? distance/1000+' km' : distance+' m';
  }
  drawContext(ctx,p,f,w,h) {
    const s=this.s, geo=s.geography;
    const imagery=this.tiles.draw(ctx,f,w,h);
    const key=[...f.xy([0,0]),f.scale,w,h,p.ink].join('/');
    if(geo?.shapes && this.contextCache?.key!==key) {
      const base=s.document.createElement('canvas');base.width=w;base.height=h;
      const under=base.getContext('2d');
      under.lineWidth=.65;under.strokeStyle=p.line;under.fillStyle=p.accent;
      for(const region of geo.shapes) {
        under.beginPath();
        for(const polygon of region.polygons)for(const ring of polygon)strokeLine(under,ring,f.xy,true);
        under.globalAlpha=.1;under.fill('evenodd');under.globalAlpha=.9;under.stroke();
      }
      this.contextCache={key,base};
    }
    if(this.contextCache?.key===key) {
      ctx.globalAlpha=imagery?.26:1;ctx.drawImage(this.contextCache.base,0,0,w,h);ctx.globalAlpha=1;
    }
    const labels=[];
    const title=(label,x,y)=>{
      if(x<8||x>w-12||y<38||y>h-28)return;
      if(labels.some(([a,b])=>Math.abs(a-x)<66&&Math.abs(b-y)<19))return;
      labels.push([x,y]);ctx.strokeStyle=p.surface;ctx.lineWidth=3.7;ctx.strokeText(label,x,y);
      ctx.fillStyle=p.ink;ctx.fillText(label,x,y);
    };
    if(!imagery) {
      ctx.font='11px "Segoe UI","Malgun Gothic",sans-serif';
      for(const city of geo?.places||[]) {
        if(city.kind!=='city')continue;
        const [x,y]=f.xy([city.lon,city.lat]);
        title(city.name,x,y);
      }
    }
    s.updateMapCredit(true,imagery);
  }
  drawPaths(ctx,p,project,model,travel) {
    for(const path of [model.direct,...model.reflections]) {
      const reflected=path!==model.direct;
      const color=reflected?p.caution:path.blocked?p.danger:p.accent;
      ctx.lineCap='round';ctx.lineJoin='round';ctx.lineWidth=1.8;
      ctx.strokeStyle=color;ctx.setLineDash(reflected?[7,4]:path.blocked?[3,5]:[]);
      ctx.globalAlpha=travel==null?1:.48;
      ctx.beginPath();strokeLine(ctx,path.points,project);ctx.stroke();ctx.setLineDash([]);
      if(reflected) {
        const [x,y]=project(path.points[1]);ctx.fillStyle=color;ctx.fillRect(x-4,y-4,8,8);
      } else if(path.blocked&&path.stop>0) {
        const [x,y]=project(propagationFrame(path,path.stop).head);
        ctx.beginPath();ctx.moveTo(x-4,y-4);ctx.lineTo(x+4,y+4);
        ctx.moveTo(x-4,y+4);ctx.lineTo(x+4,y-4);ctx.stroke();
      }
      if(travel==null){ctx.globalAlpha=1;continue;}
      const {head,trail}=propagationFrame(path,travel);
      ctx.globalAlpha=.94;ctx.lineWidth=3.5;ctx.beginPath();strokeLine(ctx,trail,project);ctx.stroke();
      const [x,y]=project(head);
      ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,7,0,Math.PI*2);ctx.fill();
      ctx.fillStyle=p.surface;ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();
    }
    ctx.globalAlpha=1;
  }
  drawFeatures(ctx,p,project) {
    const s=this.s;
    ctx.lineJoin = 'round';ctx.lineCap = 'round';
    for (const road of s.area.roads || []) {
      ctx.strokeStyle = p.text;ctx.globalAlpha = .48;
      ctx.lineWidth = ['primary','trunk'].includes(road.class) ? 1.7 : .8;
      ctx.beginPath();strokeLine(ctx,road.path,project);ctx.stroke();
    }
    if (this.buildings) for (const building of s.area.outlines || []) {
      ctx.beginPath();for (const ring of building.rings) strokeLine(ctx,ring,project,true);
      ctx.fillStyle = finite(building.height_m) ? p.text : p.caution;
      ctx.globalAlpha = finite(building.height_m) ? clamp(.25 + building.height_m / 240,.25,.72) : .36;
      ctx.fill('evenodd');ctx.globalAlpha = .65;ctx.strokeStyle = p.surface;ctx.lineWidth = .65;ctx.stroke();
    }
  }
  drawLabels(ctx,p,project,w,h) {
    const taken = this.s.sites.map(site=>project([site.lon,site.lat]));
    if(this.s.settings.probe) taken.push(project(this.s.settings.probe));
    const names=new Set();ctx.font='11px "Segoe UI","Malgun Gothic",sans-serif';
    ctx.lineJoin='round';ctx.lineWidth=3.4;
    const [west,south,east,north]=this.s.area.bounds;
    const [left,top]=project([west,north]),[right,bottom]=project([east,south]);
    for(const mark of this.landmarks) {
      if(names.size>=4 || names.has(mark.name)) continue;
      const [x,y]=project(mark.point), half=ctx.measureText(mark.name).width/2;
      if(x<Math.max(8,left+3)+half || x>Math.min(w-8,right-3)-half || y<Math.max(46,top+13) || y>Math.min(h-22,bottom-3) ||
        taken.some(([px,py])=>Math.abs(px-x)<half+42 && Math.abs(py-y)<27)) continue;
      ctx.strokeStyle=p.surface;ctx.strokeText(mark.name,x-half,y);ctx.fillStyle=p.ink;ctx.fillText(mark.name,x-half,y);
      taken.push([x,y]);names.add(mark.name);
    }
  }
  siteMark(ctx, site, p, project, width) {
    const s=this.s,[x,y]=project([site.lon,site.lat]),selected=site.id===s.selected,angle=(site.azimuth_deg-90)*Math.PI/180;
    ctx.save();
    if(site.service!==s.settings.service)ctx.globalAlpha=.45;
    const strength=ctx.globalAlpha;
    if (site.h_beam_deg < 360) {
      const half=site.h_beam_deg*Math.PI/360, r=selected?46:34;
      ctx.fillStyle=p.accent;ctx.globalAlpha=strength*(selected?.34:.2);ctx.beginPath();ctx.moveTo(x,y);ctx.arc(x,y,r,angle-half,angle+half);ctx.closePath();ctx.fill();ctx.globalAlpha=strength;
    }
    ctx.beginPath();ctx.arc(x,y,selected?11:9,0,Math.PI*2);ctx.fillStyle=p.accent;ctx.fill();ctx.strokeStyle=p.surface;ctx.lineWidth=2.5;ctx.stroke();
    // An antenna: the mast's head and a wave on each side.
    ctx.strokeStyle=ctx.fillStyle=p.white;ctx.lineWidth=1.5;ctx.lineCap='round';
    ctx.beginPath();ctx.arc(x,y,1.6,0,Math.PI*2);ctx.fill();
    for(const turn of [0,Math.PI]){ctx.beginPath();ctx.arc(x,y,4.8,turn-.75,turn+.75);ctx.stroke();}
    const name=s.siteName(site);
    ctx.font=(selected?'700':'600')+' 12.5px "Pretendard Variable",Pretendard,"Segoe UI","Malgun Gothic",sans-serif';const size=ctx.measureText(name).width;
    const off=x+20+size>width ? x-size-16 : x+16;
    ctx.strokeStyle=p.surface;ctx.lineWidth=4;ctx.lineJoin='round';ctx.strokeText(name,off,y+4.5);ctx.fillStyle=p.ink;ctx.fillText(name,off,y+4.5);
    ctx.restore();
  }
}
