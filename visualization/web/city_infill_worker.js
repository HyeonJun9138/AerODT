// Builds the houses, blocks and halls of one cell where the photo city has none (city_infill.js), off the main thread.
// In: {id, url, bounds, heights, side, cleared, covered, holes, photo, column, row, outlines}. Out: {id, blocks, ...buffers} or {id, failed}.
import {cellMesh,inside,joinOutlines,outlinesOf} from './city_infill_mesh.js';
import {aerialPhotoUrl} from './photo_ground_frame.js';

const PHOTO_LEVEL=17,PHOTO_SIZE=256,HIDDEN_URL='/visual-assets/environment/places/hidden.json';
const tiles=new Map();

// The aerial photograph the map lies on, for the colour of the roofs. The browser holds most of these pictures already.
// Without them the roofs take their colours from the shares of the paints in Korean cities.
async function photograph(z,x,y,signal){
  const key=z+'/'+x+'/'+y;
  if(tiles.has(key))return tiles.get(key);
  const loading=(async()=>{
    try{
      const response=await fetch(aerialPhotoUrl(x,y,z),{credentials:'same-origin',signal,priority:'low'});
      if(!response.ok)return null;
      const picture=await createImageBitmap(await response.blob()),canvas=new OffscreenCanvas(PHOTO_SIZE,PHOTO_SIZE);
      const pen=canvas.getContext('2d',{willReadFrequently:true});
      pen.drawImage(picture,0,0,PHOTO_SIZE,PHOTO_SIZE);picture.close();
      return pen.getImageData(0,0,PHOTO_SIZE,PHOTO_SIZE).data;
    }catch{return null;}
  })();
  tiles.set(key,loading);
  if(tiles.size>40)tiles.delete(tiles.keys().next().value);
  return loading;
}
// Some works and quays are painted over in the photograph, and paint tells nothing of their roofs (`veiled`). On other
// ground no house may be raised at all (`closed`), and on a building site or round a palace no low one (`bare`). All are
// outlines the tool of the ground tiles writes (build_places.py). What could not be read is asked for with the next cell.
let hidden=null;
const ruledOut=()=>hidden??=fetch(HIDDEN_URL).then(answer=>answer.ok?answer.json():Promise.reject()).catch(()=>{hidden=null;return {};});
const reaching=(rings,[west,south,east,north])=>(rings??[]).filter(ring=>ring.some(([lon])=>lon>west)&&ring.some(([lon])=>lon<east)&&
  ring.some(([,lat])=>lat>south)&&ring.some(([,lat])=>lat<north));
async function photoOf([west,south,east,north],signal){
  if(typeof OffscreenCanvas==='undefined'||typeof createImageBitmap==='undefined')return null;
  const veils=reaching((await ruledOut()).veiled,[west,south,east,north]);
  const n=2**PHOTO_LEVEL,column=lon=>(lon+180)/360*n;
  const row=lat=>{const s=Math.sin(lat*Math.PI/180);return (.5-Math.log((1+s)/(1-s))/(4*Math.PI))*n;};
  const x0=Math.floor(column(west)),x1=Math.floor(column(east)),y0=Math.floor(row(north)),y1=Math.floor(row(south)),parts=new Map();
  await Promise.all(Array.from({length:(x1-x0+1)*(y1-y0+1)},async(_,k)=>{
    const x=x0+k%(x1-x0+1),y=y0+Math.floor(k/(x1-x0+1));
    parts.set(x+'/'+y,await photograph(PHOTO_LEVEL,x,y,signal));
  }));
  return (lon,lat,out)=>{
    const x=column(lon),y=row(lat),tile=parts.get(Math.floor(x)+'/'+Math.floor(y));
    if(!tile||veils.some(ring=>inside([lon,lat],ring)))return false;
    const at=4*(Math.floor((y-Math.floor(y))*PHOTO_SIZE)*PHOTO_SIZE+Math.floor((x-Math.floor(x))*PHOTO_SIZE));
    out[0]=tile[at];out[1]=tile[at+1];out[2]=tile[at+2];
    return true;
  };
}

// What stands there and is missing in the register, one file for a whole town, asked for with its first cell.
const towns=new Map();
function townOutlines(address){
  if(!address)return null;
  if(!towns.has(address))towns.set(address,fetch(address,{credentials:'same-origin',priority:'low'}).then(r=>r.ok?r.arrayBuffer():null).catch(()=>null));
  return towns.get(address);
}

const running=new Map();
self.onmessage=async({data})=>{
  const {id}=data;
  if(data.abort){running.get(id)?.abort();return;}
  const controller=new AbortController();running.set(id,controller);
  try{
    const signal=AbortSignal.any?AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]):controller.signal;
    const [answer,photo,town]=await Promise.all([fetch(data.url,{credentials:'same-origin',signal,priority:'low'}),
      data.photo?photoOf(data.bounds,signal):null,townOutlines(data.outlines)]);
    if(!answer.ok)throw Error('No outlines');
    let buildings=(await answer.json()).buildings??[];
    if(town)try{buildings=joinOutlines(buildings,outlinesOf(town,data.column,data.row));}catch{/* the register alone, as before */}
    const told=await ruledOut(),cleared=[...data.cleared??[],...reaching(told.closed,data.bounds)],bare=reaching(told.bare,data.bounds);
    const mesh=cellMesh(buildings,{...data,photo,cleared,bare});
    self.postMessage({id,...mesh},[mesh.vertices.buffer,mesh.indices.buffer]);
  }catch(error){
    self.postMessage({id,failed:true,reason:String(error?.message??error).slice(0,120)});
  }finally{running.delete(id);}
};
