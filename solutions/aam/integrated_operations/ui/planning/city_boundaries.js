// A small static presentation index. It never fetches or owns live world state.
const CELL=.5;
const cell=(x,y)=>`${Math.floor(x/CELL)},${Math.floor(y/CELL)}`;
function inRing(x,y,ring) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,yi]=ring[i],[xj,yj]=ring[j];
    const cross=(x-xi)*(yj-yi)-(y-yi)*(xj-xi);
    if(Math.abs(cross)<1e-12&&x>=Math.min(xi,xj)&&x<=Math.max(xi,xj)&&y>=Math.min(yi,yj)&&y<=Math.max(yi,yj))return true;
    if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)inside=!inside;
  }
  return inside;
}
export class CityBoundaryIndex {
  constructor(document) {
    if(document?.type!=='FeatureCollection'||!Array.isArray(document.features))throw new Error('시 경계 자료 형식 오류');
    this.cells=new Map();
    for(const {properties,geometry} of document.features){
      if(!properties?.id||!properties.name)throw new Error('시 경계 이름 누락');
      const polygons=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:null;
      if(!polygons)throw new Error('시 경계 도형 오류');
      const city={id:properties.id,name:properties.name};
      for(const rings of polygons){
        if(!rings[0]?.length)continue;
        let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
        for(const [x,y] of rings[0]){west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);}
        if(![west,south,east,north].every(Number.isFinite)||west < -180||east > 180||south < -90||north > 90)throw new Error('시 경계 좌표 오류');
        const polygon={city,rings,west,south,east,north};
        for(let x=Math.floor(west/CELL);x<=Math.floor(east/CELL);x++)for(let y=Math.floor(south/CELL);y<=Math.floor(north/CELL);y++){
          const key=`${x},${y}`;if(!this.cells.has(key))this.cells.set(key,[]);this.cells.get(key).push(polygon);
        }
      }
    }
  }
  lookup({longitude:x,latitude:y}) {
    if(!Number.isFinite(x)||!Number.isFinite(y))return null;
    for(const polygon of this.cells.get(cell(x,y))??[]){
      const {west,south,east,north,rings}=polygon;
      if(x<west||x>east||y<south||y>north||!inRing(x,y,rings[0]))continue;
      if(!rings.slice(1).some(ring=>inRing(x,y,ring)))return polygon.city;
    }
    return null;
  }
}
// 2.9 MB that only the place hint of an editor reads: asked for when one first points at the map, not on every entry.
// The file is named by its date, so the browser keeps it. Reading it and indexing it take some 20 ms each on a fast
// computer: they are two tasks, so that the map is drawn between them.
export async function loadCityBoundaries({signal,fetch=globalThis.fetch,pause=()=>new Promise(done=>setTimeout(done))}={}){
  const response=await fetch(new URL('./geography/korea_cities_20260701.json',import.meta.url).href,{signal});
  if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const data=await response.json();
  await pause();
  return new CityBoundaryIndex(data);
}
