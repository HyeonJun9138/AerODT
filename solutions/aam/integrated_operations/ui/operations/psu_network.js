import {buildElement,buildSvg} from '../../../../../platform/web/dom_builder.js';

// A local north-up chart, in kilometres. Only published legs become solid lines.
// Keep the regional extent fixed as flights appear and disappear between polls.
function point(item){
  const lat=item?.latitude_deg??item?.latitude,lon=item?.longitude_deg??item?.longitude;
  return Number.isFinite(lat)&&Math.abs(lat)<=90&&Number.isFinite(lon)&&Math.abs(lon)<=180?[lon,lat]:null;
}
export function regionGeometry(environment,ports,tracks){
  const network=environment?.network??{},nodes=new Map(),legs=[],sites=new Map();
  for(const node of [...(network.nodes??[]),...(network.fatos??[])]){
    const xy=point(node);
    if(xy)nodes.set(node.id,xy);
    if(xy&&node.vertiport&&!sites.has(node.vertiport))sites.set(node.vertiport,xy);
  }
  for(const port of environment?.vertiports??[]){
    const xy=point(port.layout?.frame)??point(port);
    if(xy)sites.set(port.id,xy);
  }
  for(const link of network.links??[]){
    const a=nodes.get(link.from),b=nodes.get(link.to);
    if(a&&b&&!link.problem)legs.push([a,b]);
  }
  // Inactive routes may be hundreds of kilometres away in a different region.
  const points=ports.map(p=>sites.get(p.id)).filter(Boolean);
  if(!points.length)points.push(...tracks.map(t=>point(t)).filter(Boolean));
  if(!points.length)return null;
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const cx=(Math.min(...xs)+Math.max(...xs))/2,cy=(Math.min(...ys)+Math.max(...ys))/2;
  const kx=111.32*Math.max(.01,Math.cos(cy*Math.PI/180)),ky=111.32;
  return {sites,legs,dx:Math.max(2,(Math.max(...xs)-Math.min(...xs))*kx),
    dy:Math.max(2,(Math.max(...ys)-Math.min(...ys))*ky),local:([x,y])=>[(x-cx)*kx,(cy-y)*ky]};
}

export class PsuNetwork {
  constructor(document,onPort,onTrack){
    this.document=document;this.onPort=onPort;this.onTrack=onTrack;
    const e=(...args)=>buildElement(document,...args);
    this.svg=buildSvg(document,'svg',{role:'img','aria-label':'북쪽이 위인 버티포트 대기 분포와 비행 위치'});
    this.empty=e('div',{class:'psu-map-empty'});
    const control=(text,label,onclick)=>e('button',{type:'button',text,title:label,'aria-label':label,onclick});
    this.more=control('+','권역도 확대',()=>this.zoomBy(1.6));
    this.less=control('−','권역도 축소',()=>this.zoomBy(1/1.6));
    this.node=e('div',{class:'psu-map'},this.svg,this.empty,
      e('div',{class:'psu-map-tools'},this.more,this.less,control('맞춤','전체 권역 맞춤',()=>{this.fit();this.draw();})));
    this.fit();
    this.svg.onpointerdown=event=>{
      if(event.button!==0||!this.view)return;
      this.drag={id:event.pointerId,x:event.clientX,y:event.clientY,cx:this.cx,cy:this.cy,scale:this.view.scale};
    };
    this.svg.onpointermove=event=>{
      const d=this.drag;if(!d||event.pointerId!==d.id)return;
      const dx=event.clientX-d.x,dy=event.clientY-d.y;
      if(!d.moved&&Math.hypot(dx,dy)<5)return;
      if(!d.moved)this.svg.setPointerCapture?.(d.id);
      d.moved=true;this.cx=d.cx-dx/d.scale;this.cy=d.cy-dy/d.scale;
      if(!this.frame)this.frame=this.document.defaultView.requestAnimationFrame(()=>{this.frame=null;this.draw();});
    };
    this.svg.onpointercancel=this.svg.onpointerup=this.svg.onlostpointercapture=()=>{this.drag=null;};
    this.svg.onpointerleave=()=>{if(!this.drag?.moved)this.drag=null;};
    const Observer=document.defaultView?.ResizeObserver;
    if(Observer){this.observer=new Observer(()=>this.draw());this.observer.observe(this.node);}
  }
  fit(){this.zoom=1;this.cx=0;this.cy=0;this.beforeSelection=null;}
  zoomBy(factor){
    this.zoom=Math.min(16,Math.max(1,this.zoom*factor));
    if(this.zoom===1)this.fit();
    this.draw();
  }
  update(environment,ports,tracks,portId,selection){
    const regionKey=JSON.stringify(ports.map(p=>p.id).sort());
    const reset=this.environment!==environment||!this.geometry||this.regionKey!==regionKey;
    this.regionKey=regionKey;
    Object.assign(this,{environment,ports,tracks,portId,selection});
    if(reset){this.geometry=regionGeometry(environment,ports,tracks);this.fit();}
    if(!selection&&this.beforeSelection){
      Object.assign(this,this.beforeSelection);this.beforeSelection=null;
    }
    if(!portId&&this.lastPort)this.fit();
    if(portId&&portId!==this.lastPort&&this.geometry?.sites.has(portId)){
      [this.cx,this.cy]=this.geometry.local(this.geometry.sites.get(portId));
      this.zoom=Math.max(this.zoom,Math.min(6,Math.max(this.geometry.dx,this.geometry.dy)/14));
    }
    this.lastPort=portId;
    const xy=point(selection)??this.geometry?.sites.get(selection?.port);
    if(selection&&selection.key!==this.focusKey&&xy&&this.geometry){
      this.beforeSelection??={cx:this.cx,cy:this.cy,zoom:this.zoom};
      [this.cx,this.cy]=this.geometry.local(xy);
      // Open a local view once. Further panning belongs to the operator.
      this.zoom=Math.max(this.zoom,Math.min(6,Math.max(this.geometry.dx,this.geometry.dy)/12));
    }
    this.focusKey=selection?.key;
    this.draw();
  }
  draw(){
    const g=this.geometry,s=(...args)=>buildSvg(this.document,...args);
    this.svg.setAttribute('data-zoomed',String(this.zoom>1));
    const w=this.node.clientWidth??560,h=this.node.clientHeight??340;
    if(!w||!h)return;
    this.empty.hidden=Boolean(g);
    this.svg.hidden=!g;this.more.disabled=!g||this.zoom>=16;this.less.disabled=!g||this.zoom<=1;
    if(!g){this.svg.replaceChildren();this.view=null;this.empty.textContent='위치 정보 수신 대기';return;}
    const scale=this.zoom*Math.max(.01,Math.min((w-80)/g.dx,(h-112)/g.dy));
    this.cx=Math.max(-g.dx/2,Math.min(g.dx/2,this.cx));
    this.cy=Math.max(-g.dy/2,Math.min(g.dy/2,this.cy));
    this.view={scale,w,h};
    const pixel=xy=>{
      const [x,y]=g.local(xy);
      return [Math.round(w/2+(x-this.cx)*scale),Math.round(h/2+(y-this.cy)*scale)];
    };
    const inView=([x,y])=>x>=0&&x<=w&&y>=0&&y<=h;
    const layers=[],boxes=[],labels=[];
    const label=(x,y,name,offset,cls)=>{
      const width=Array.from(name).reduce((n,c)=>n+(/[ -~]/.test(c)?7:12),4);
      for(const [lx,ly] of [[x,y+offset+10],[x,y-offset-10],[x+offset+width/2,y],[x-offset-width/2,y]]){
        const a=lx-width/2,b=lx+width/2,t=ly-9,u=ly+9;
        if(a<1||b>w-1||t<1||u>h-1||boxes.some(r=>r.a<b&&a<r.b&&r.t<u&&t<r.u))continue;
        boxes.push({a,b,t,u});
        labels.push(s('text',{x:lx,y:ly+4,text:name,class:'psu-map-label '+cls,'text-anchor':'middle'}));
        return;
      }
    };
    boxes.push({a:w-144,b:w,t:0,u:47},{a:0,b:82,t:h-26,u:h},{a:0,b:44,t:0,u:30});
    const legPath=g.legs.map(([a,b])=>[pixel(a),pixel(b)]).filter(([a,b])=>
      Math.max(a[0],b[0])>=0&&Math.min(a[0],b[0])<=w&&Math.max(a[1],b[1])>=0&&Math.min(a[1],b[1])<=h)
      .map(([a,b])=>'M'+a+'L'+b).join('');
    if(legPath)layers.push(s('path',{class:'psu-map-legs',d:legPath}));
    const markers=[];
    for(const p of this.ports){
      const xy=g.sites.get(p.id);if(!xy)continue;
      const pos=pixel(xy);if(!inView(pos))continue;
      const [x,y]=pos,r=p.wait?(w<460&&p.wait<10?11:14):(w<460?5:7);
      if(p.wait||p.id===this.portId)boxes.push({a:x-r,b:x+r,t:y-r,u:y+r});
      markers.push({x,y,p,r});
    }
    const selected=this.selection;
    const pins=[];
    // Draw the high-priority traffic last. The dashed segment is only the
    // selected aircraft's assigned bay, never an inferred or commanded leg.
    for(const row of [...this.tracks].reverse()){
      if(!row.air)continue;
      const xy=point(row);if(!xy)continue;
      const pos=pixel(xy);if(!inView(pos))continue;
      const [x,y]=pos,active=selected?.key===row.key;
      const direction=Number.isFinite(row.heading_deg)?row.heading_deg:null;
      const marker=s('g',{class:'psu-map-flight',transform:'translate('+x+' '+y+')',
        'data-tone':row.tone,'data-active':String(active),onclick:()=>this.onTrack(row.key)},
        s('title',{text:row.aircraft_id+', '+row.title}),s('circle',{r:9,fill:'transparent'}),
        active?s('circle',{r:11,class:'psu-map-ring'}):null,
        // A bead with a paler tail where it came from, as on the globe's map.
        direction==null?null:s('path',{class:'psu-map-wake',d:'M-3.7 1C-2.7 5.5 -.9 9.5 0 14C.9 9.5 2.7 5.5 3.7 1Z',transform:'rotate('+direction+')'}),
        s('circle',{r:4.2,class:'psu-map-craft'}));
      if(active){
        const target=row.instruction?.holding_target;
        if(row.wait&&Array.isArray(target)&&point({latitude:target[0],longitude:target[1]})){
          const [tx,ty]=pixel([target[1],target[0]]);
          layers.push(s('path',{class:'psu-map-target',d:'M'+x+','+y+'L'+tx+','+ty}));
          if(inView([tx,ty])){
            pins.push(s('circle',{class:'psu-map-target',cx:tx,cy:ty,r:9}));
            label(tx,ty,'대기점 '+(row.instruction.holding_slot??''),10,'is-active');
          }
        }
        pins.push(marker);label(x,y,row.aircraft_id,13,'is-active');
      }
      else layers.push(marker);
    }
    // Crowded sites keep their count, even if their name has to be read in
    // the port picker. Give the selected and most congested sites first choice.
    markers.sort((a,b)=>Number(b.p.id===this.portId)-Number(a.p.id===this.portId)||b.p.wait-a.p.wait);
    const deckPins=[];
    for(const {x,y,p,r} of markers){
      const active=p.id===this.portId||p.id===selected?.port;
      if(!p.wait&&!active){
        if(boxes.some(b=>b.a<x+r&&x-r<b.b&&b.t<y+r&&y-r<b.u))continue;
        boxes.push({a:x-r,b:x+r,t:y-r,u:y+r});
      }
      label(x,y,p.name,r+2,active?'is-active':p.wait?'is-waiting':'');
      const airShare=p.wait?100*p.air/p.wait:0;
      deckPins.push(s('g',{class:'psu-map-port',transform:'translate('+x+' '+y+')',
        'data-active':String(active),'data-wait':String(Boolean(p.wait)),onclick:()=>this.onPort(p.id)},
        s('title',{text:p.name+', 공중 대기 '+p.air+', 지상 대기 '+p.ground}),
        s('circle',{r:r+4,fill:'transparent'}),active?s('circle',{r:r+4,class:'psu-map-ring'}):null,
        s('circle',{r,class:'psu-map-site'}),
        p.air?s('circle',{r,class:'psu-map-arc',pathLength:100,'stroke-dasharray':airShare+' 100',transform:'rotate(-90)'}):null,
        p.wait?s('text',{y:4,'text-anchor':'middle',text:p.wait}):s('circle',{r:2.5,class:'psu-map-dot'})));
    }
    const km=Math.pow(10,Math.floor(Math.log10(68/scale)));
    const span=km*(5*km*scale<=68?5:2*km*scale<=68?2:1);
    const legend=s('g',{class:'psu-map-scale',transform:'translate(12 '+(h-10)+')'},
      s('path',{d:'M0 -4V0H'+Math.round(scale*span)+'v-4'}),
      s('text',{y:-7,text:span>=1?span+' km':Math.round(span*1000)+' m'}));
    this.svg.setAttribute('viewBox','0 0 '+w+' '+h);
    this.svg.replaceChildren(...layers,...deckPins.reverse(),...labels,...pins,legend);
  }
  destroy(){this.observer?.disconnect();if(this.frame)this.document.defaultView.cancelAnimationFrame(this.frame);}
}
