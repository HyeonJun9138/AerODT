export const KOREA=[124,32.7,132.1,38.7];

export function nationalShapes(geo) {
  function compact(ring) {
    const points=[ring[0]];
    for(const point of ring.slice(1,-1)) {
      const last=points.at(-1);
      if(Math.abs(point[0]-last[0])+Math.abs(point[1]-last[1])>.001)points.push(point);
    }
    return [...points,ring.at(-1)];
  }
  return geo.features.map(({geometry,properties})=>{
    const polygons=geometry.type==='MultiPolygon'?geometry.coordinates:geometry.type==='Polygon'?[geometry.coordinates]:[];
    return {name:properties.name,province:properties.province,polygons:polygons.map(poly=>poly.map(compact))};
  });
}

const rad=Math.PI/180;
const tileX=(lon,n)=>(lon+180)*n/360;
const tileY=(lat,n)=>(1-Math.asinh(Math.tan(lat*rad))/Math.PI)*n/2;
const longitude=(x,n)=>x*360/n-180;
const latitude=(y,n)=>Math.atan(Math.sinh(Math.PI*(1-2*y/n)))/rad;

// Request only tiles intersecting the visible Korean bounds at a useful level of detail.
export function visibleTiles(frame,w,h,bounds) {
  const [wl,nt]=frame.geo([0,0],false), [er,sb]=frame.geo([w,h],false);
  const [west,south,east,north]=bounds;
  const left=Math.max(wl,west),top=Math.min(nt,north),right=Math.min(er,east),bottom=Math.max(sb,south);
  if(left>=right || bottom>=top)return [];
  const z=Math.max(6,Math.min(17,Math.round(Math.log2(frame.scale*111320*360*Math.cos((top+bottom)*rad/2)/256))));
  const n=2**z, result=[];
  for(let y=Math.floor(tileY(top,n));y<=Math.floor(tileY(bottom,n));y++) {
    for(let x=Math.floor(tileX(left,n));x<=Math.floor(tileX(right,n));x++) {
      result.push({key:[z,y,x].join('/'),bounds:[longitude(x,n),latitude(y+1,n),longitude(x+1,n),latitude(y,n)]});
    }
  }
  return result.length<=72?result:[];
}

export class ContextTiles {
  constructor(studio, redraw) {
    this.s=studio;this.redraw=redraw;this.cache=new Map();this.signature='';
  }
  cancel() {clearTimeout(this.timer);this.signature='';}
  draw(ctx,frame,w,h) {
    if(!this.s.window.Image || this.enabled===false)return false;
    const tiles=visibleTiles(frame,w,h,KOREA);
    const signature=tiles.map(t=>t.key).join(',');
    if(signature!==this.signature) {
      this.signature=signature;
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>void this.load(tiles,signature),160);
    }
    let visible=false;
    ctx.save();ctx.globalAlpha=.65;
    for(const tile of tiles) {
      const image=this.cache.get(tile.key);
      if(!image?.complete || !image.naturalWidth || image.naturalWidth<16)continue;
      const [west,south,east,north]=tile.bounds;
      const [x,y]=frame.xy([west,north]), [right,bottom]=frame.xy([east,south]);
      ctx.drawImage(image,x,y,right-x+.4,bottom-y+.4);visible=true;
    }
    ctx.restore();
    return visible;
  }
  async load(tiles,signature) {
    if(this.enabled==null) {
      this.config??=this.s.window.fetch('/api/v1/comm-studio/globe').then(r=>r.ok?r.json():null).catch(()=>null);
      this.enabled=Boolean((await this.config)?.vworld_buildings);
    }
    if(!this.enabled || this.signature!==signature || !this.s.active)return;
    for(const {key} of tiles) {
      if(this.cache.has(key))continue;
      while(this.cache.size>=96)this.cache.delete(this.cache.keys().next().value);
      const image=new this.s.window.Image();
      image.onload=()=>{if(this.s.active)this.redraw();};
      this.cache.set(key,image);
      image.src='/api/visualization/vworld/tiles/Base/'+key+'.png';
    }
  }
}
