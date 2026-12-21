import {KOREA,ContextTiles} from './national_context.js';
import {propagationFrame} from './link_replay.js';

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

export function categoryFor(cell, layer, threshold = 5, sensitivity = -100) {
  if (!cell) return 'unknown';
  if (layer === 'coverage') return cell.covered === true ? 'pass' : cell.covered === false ? 'fail' : 'unknown';
  if (layer === 'los') return cell.los === true ? 'clear' : cell.los === false ? 'blocked' : 'unknown';
  const value = layer === 'rx' ? cell.rx_dbm : cell.sinr_db;
  const limit = layer === 'rx' ? sensitivity : threshold;
  if (!finite(value)) return 'unknown';
  if (value < limit) return 'fail';
  return value < limit + 10 ? 'margin' : 'strong';
}
export function schemeFor(layer, threshold = 5, sensitivity = -100) {
  const limit = layer === 'rx' ? sensitivity : threshold;
  const unit = layer === 'rx' ? ' dBm' : ' dB';
  const groups = layer === 'los' ? [['clear','가시','ok'],['blocked','차폐','danger']] :
    layer === 'coverage' ? [['pass','수신 가능','ok'],['fail','기준 미달','danger']] :
    [['strong','≥ ' + (limit + 10) + unit,'ok'],['margin',limit + ' ~ ' + (limit + 10) + unit,'caution'],['fail','< ' + limit + unit,'danger']];
  return [...groups, ['unknown','판정 불가','idle']].map(([id,label,tone]) => ({id,label,tone}));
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
  ctx.fillStyle = p.surface;ctx.fillRect(0, 0, cols, rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x, z = dem[i];
      if (terrain && finite(z)) {
        const slope = (dem[i - 1] ?? z) - (dem[i + 1] ?? z) + (dem[i - cols] ?? z) - (dem[i + cols] ?? z);
        ctx.fillStyle = p.ok;
        ctx.globalAlpha = clamp(.09 + (z - low) / Math.max(1, high - low) * .35 + clamp(slope / 55, -.12, .16), .03, .65);
        ctx.fillRect(x,y,1,1);
      } else if (terrain) {
        ctx.fillStyle = p.idle;ctx.globalAlpha = (x + y) % 2 ? .1 : .3;ctx.fillRect(x,y,1,1);
      }
      if (buildings && !area.outlines?.length && (roofs[i] > 0 || roofs[i] === null)) {
        ctx.globalAlpha = roofs[i] === null ? .22 : clamp(.24 + roofs[i]/150, .24, .82);
        ctx.fillStyle = roofs[i] === null ? p.caution : p.text;ctx.fillRect(x,y,1,1);
      }
    }
  }
  return stamp;
}
function rfBitmap(document, result, layer, p, settings) {
  const stamp = document.createElement('canvas');stamp.width = result.cols;stamp.height = result.rows;
  const ctx = stamp.getContext('2d');
  const lookup = Object.fromEntries(schemeFor(layer, settings.min_sinr_db, settings.sensitivity_dbm).map(s => [s.id, p[s.tone]]));
  result.cells.forEach((cell,i) => {
    const id = categoryFor(cell, layer, settings.min_sinr_db, settings.sensitivity_dbm);
    const x = i % result.cols, y = Math.floor(i/result.cols);
    ctx.fillStyle = lookup[id];ctx.globalAlpha = id === 'unknown' ? ((x+y)%4 ? .08 : .19) : .9;ctx.fillRect(x,y,1,1);
  });
  return stamp;
}

export class CommMap {
  constructor(studio, canvas) {
    this.s = studio;this.canvas = canvas;this.zoom = 1;this.center = null;
    this.mode='map';
    this.touches = new Map();this.tiles=new ContextTiles(studio,()=>this.draw());
    this.drag = null;this.terrain = true;this.buildings = true;this.layer = 'coverage';
    canvas.onpointerdown = e => this.pointerDown(e);canvas.onpointermove = e => this.pointerMove(e);
    canvas.onpointerup = e => this.pointerUp(e);canvas.onpointercancel = e => {this.endGesture(e);this.drag=null;this.draw();};
    canvas.onpointerleave = () => {if(!this.drag)this.s.coords.textContent='';};
    canvas.onwheel = e => {
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?160:1);
      this.zoomBy(Math.exp(clamp(-delta*.0025,-.7,.7)),this.pixel(e));
    };
    canvas.onkeydown = e => {
      if (e.key === 'Escape') {this.s.setTool('select');return;}
      if (e.key === '+' || e.key === '=') this.zoomBy(1.25);
      else if (e.key === '-') this.zoomBy(.8);
      else if (e.key === '0') this.fitOpeningView();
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
      const [west,south,east,north]=this.focusBounds();
      const [left,bottom,right,top]=bounds;
      this.zoom=Math.min((east-west)/(right-left),(north-south)/(top-bottom));
      this.center=[(left+right)/2,(bottom+top)/2];
    }
    this.s.coords.textContent='';this.draw();
  }
  fitOpeningView() {
    this.fit(this.homeBounds||yeouidoOverview);
  }
  setMode(mode) {
    if(this.mode===mode)return;
    this.mode=mode;this.drag=null;this.touches.clear();this.pinching=false;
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
  minZoom() {
    return mapFrame(this.country(),this.w,this.h).scale/this.baseScale();
  }
  fitCountry() {
    const [w,s,e,n]=this.country();
    this.zoom=this.minZoom();this.center=[(w+e)/2,(s+n)/2];this.draw();
  }
  analysisVisible() {
    if(this.mode!=='analysis'||!this.frame||!this.s.area)return false;
    const [w,s,e,n]=this.s.area.bounds;
    const [x,y]=this.frame.xy([(w+e)/2,(s+n)/2]);
    return x>=0&&x<=this.w&&y>=0&&y<=this.h;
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
    this.setCenter([cx,cy]);this.draw();
  }
  zoomBy(factor, pixel) {
    if (!this.frame) return;
    const anchor = pixel && this.frame.geo(pixel,false);
    this.zoom = clamp(this.zoom * factor, this.minZoom(), 12);
    if (anchor) {
      const f = this.makeFrame(), next = f.geo(pixel,false), current = f.geo([this.w/2,this.h/2],false);
      this.setCenter([current[0]+anchor[0]-next[0],current[1]+anchor[1]-next[1]]);
    }
    this.draw();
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
    if (e.button !== 0 || !this.frame || this.s.loading) return;
    const pixel = this.pixel(e);
    if(e.pointerType==='touch') {
      this.touches.set(e.pointerId,pixel);
      if(this.touches.size>1)this.pinching=true;
    }
    this.canvas.setPointerCapture?.(e.pointerId);
    if(this.pinching){this.drag=null;return;}
    const site = this.mode==='analysis' && this.s.tool==='select' && this.s.sites.findLast(s => {
      const [x,y] = this.frame.xy([s.lon,s.lat]);return Math.hypot(x-pixel[0],y-pixel[1]) < 16;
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
    const bounds=this.s.area?.bounds;
    if (this.mode==='analysis'&&bounds&&point[0]>=bounds[0]&&point[0]<=bounds[2]&&point[1]>=bounds[1]&&point[1]<=bounds[3]) {
      const a=this.s.area,[w,s,e,n]=a.bounds;
      const cell=Math.round((n-point[1])/(n-s)*(a.rows-1))*a.cols+Math.round((point[0]-w)/(e-w)*(a.cols-1));
      const roof=a.building_m[cell];
      this.s.coords.textContent=point[1].toFixed(5)+'° N  '+point[0].toFixed(5)+'° E, 지면 '+
        (finite(a.terrain_m[cell])?Math.round(a.terrain_m[cell])+' m':'미상')+', 건물 '+(finite(roof)?Math.round(roof)+' m':'미상');
    } else {
      const [x,y]=this.frame.geo(pixel,false);
      this.s.coords.textContent=y.toFixed(5)+'° N  '+x.toFixed(5)+'° E';
    }
    if (!drag || drag.id !== e.pointerId) return;
    if (Math.hypot(pixel[0]-drag.start[0],pixel[1]-drag.start[1]) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.site) {
      drag.point = point;this.draw();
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
      this.s.pickSite(drag.site.id);
      if (drag.moved && onMap) this.s.editSite(drag.site.id,{lon:point[0],lat:point[1]});
    } else if (!drag.moved&&onMap&&this.mode==='analysis') {
      if (this.s.tool === 'add') this.s.addSite(point);
      else if (this.s.tool === 'route') this.s.appendRoute(point);
      else if (this.s.tool === 'probe') this.s.pickProbe(point);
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
    if(this.mode==='map')return;
    if(s.area&&s.result)this.drawOverlay(ctx,p,f,w,h,dpr);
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
      ctx.globalAlpha=.43;ctx.drawImage(this.baseCache.canvas,0,0,w,h);
    }
    const result = !s.stale && s.result;
    if (result?.cells?.length && this.layer !== 'base') {
      if (!this.rf) this.rf = rfBitmap(s.document,result,this.layer,p,s.settings);
      const [rw,rs,re,rn]=result.bounds;
      const [x,y]=project([rw,rn]),[x2,y2]=project([re,rs]);
      const dx=(x2-x)/(this.rf.width-1),dy=(y2-y)/(this.rf.height-1);
      ctx.globalAlpha=.47;ctx.imageSmoothingEnabled=false;
      ctx.drawImage(this.rf,x-dx/2,y-dy/2,x2-x+dx,y2-y+dy);
      ctx.imageSmoothingEnabled=true;
    }
    ctx.globalAlpha=1;
    if(this.buildings) this.drawLabels(ctx,p,project,w,h);
    ctx.restore();
  }
  drawLinks(ctx,p,project,w,h) {
    const s=this.s;
    ctx.save();
    if (s.settings.route?.length) {
      ctx.beginPath();strokeLine(ctx,s.settings.route,project);ctx.strokeStyle=p.surface;ctx.lineWidth=4;ctx.stroke();
      ctx.strokeStyle=p.accent;ctx.lineWidth=2;ctx.setLineDash([6,4]);ctx.stroke();ctx.setLineDash([]);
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
    const pos = this.drag?.site?.id === site.id && this.drag.point ? this.drag.point : [site.lon,site.lat];
    const [x,y]=project(pos), selected=site.id===this.s.selected, angle=(site.azimuth_deg-90)*Math.PI/180;
    if (site.h_beam_deg < 360) {
      const half=site.h_beam_deg*Math.PI/360, r=selected?36:26;
      ctx.fillStyle=p.accent;ctx.globalAlpha=selected?.32:.17;ctx.beginPath();ctx.moveTo(x,y);ctx.arc(x,y,r,angle-half,angle+half);ctx.closePath();ctx.fill();ctx.globalAlpha=1;
    }
    ctx.beginPath();ctx.arc(x,y,selected?8:6,0,Math.PI*2);ctx.fillStyle=selected?p.accent:p.surface;ctx.fill();
    ctx.strokeStyle=selected?p.surface:p.ink;ctx.lineWidth=2;ctx.stroke();
    ctx.beginPath();ctx.arc(x,y,2,0,Math.PI*2);ctx.fillStyle=selected?p.white:p.ink;ctx.fill();
    ctx.font='bold 11px Consolas, monospace';const size=ctx.measureText(site.id).width;
    const off=x+16+size>width ? x-size-14 : x+10;
    ctx.fillStyle=p.surface;ctx.fillRect(off,y-8,size+8,16);ctx.fillStyle=p.ink;ctx.fillText(site.id,off+4,y+4);
  }
}
