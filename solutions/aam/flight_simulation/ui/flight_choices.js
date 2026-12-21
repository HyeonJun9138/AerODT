import {labId} from '../../../../platform/web/shell/flight_lab_link.js';

// A small projection of the same catalog that the selected flight will validate again.
// Neither a flight, a 3D viewer nor a control connection is started here.
// `site`: a listed flying place of the rotor aircraft (the home field without it).
export function flightCatalogUrl(family,site){
  const url='/api/v1/drone/config'+(family==='multirotor'?'?include_aam=true':'?family='+family);
  return site&&family==='multirotor'?url+'&site='+encodeURIComponent(site):url;
}

// The flying place last chosen in this browser: the flight room keeps it under the same name (drone_studio.js).
const PLACE_KEY='aerodt.drone.place';
export function rememberedPlace(storage){
  try{
    const saved=(storage??globalThis.localStorage)?.getItem(PLACE_KEY);
    return typeof saved==='string'&&/^[a-z0-9_]{1,64}$/.test(saved)?saved:null;
  }catch{return null;}
}
export function rememberPlace(id,storage){
  try{(storage??globalThis.localStorage)?.setItem(PLACE_KEY,id);}catch{/* not kept */}
}

export function placeArea(site,en){
  if(!en)return site.area;
  if(!site.vertiport)return site.area_en;
  return site.area_en||({'수도권':'Seoul Area','울산':'Ulsan','울산 실증':'Ulsan Demo'})[site.area]||site.area;
}

// A workspace may reuse a VP number at a new location. A photo belongs to the surveyed
// location as well as to the ID. The chooser never starts a Cesium scene to render its cards.
export function placePreview(site){
  if(!/^[a-z0-9_]{1,64}$/.test(site?.id??''))return null;
  if(!site.vertiport)return new URL('./places/'+site.id+'.webp',import.meta.url).pathname;
  if(!Number.isFinite(site.latitude)||!Number.isFinite(site.longitude))return null;
  const key=[site.id,Math.round(site.latitude*1e6),Math.round(site.longitude*1e6)].join('_');
  return new URL('./places/vertiports/'+key+'.webp',import.meta.url).pathname;
}

// The runway aircraft always fly from the home field.
export function placeChoices(sites,en,storage){
  const listed=(Array.isArray(sites)?sites:[]).filter(site=>typeof site?.id==='string'&&/^[a-z0-9_]{1,64}$/.test(site.id)
    &&typeof site.name==='string'&&site.name.trim());
  if(listed.length<2)return null;
  const home=(listed.find(site=>site.home)??listed[0]).id,kept=rememberedPlace(storage);
  return {
    title:en?'Choose a place':'장소 선택',home,portTitle:en?'Choose a vertiport':'버티포트 선택',
    portRestriction:en?'Vertical takeoff aircraft only':'수직 이착륙 기체 전용',
    selected:listed.some(site=>site.id===kept)?kept:home,
    remember:id=>rememberPlace(id,storage),
    items:listed.map(site=>{
      const name=en?site.name_en||site.name:site.name,area=placeArea(site,en);
      const label=(en?site.short_en:site.short)||name;
      return {id:site.id,name,area,vertiport:site.vertiport,preview:placePreview(site),
        label:site.vertiport?label.replace(/\s+(?:버티포트|Vertiport)$/i,''):label,
        hint:[area,site.vertiport,en?site.highlight_en:site.highlight].filter(Boolean).join(', ')};
    }),
  };
}

export async function loadFlightChoices(tasks,language,signal,request=globalThis.fetch){
  if(signal?.aborted)return null;
  const en=language==='en';
  let sites=null;
  const groups=[
    {id:'vertical',label:en?'Drones':'드론',items:[]},
    {id:'aam',label:en?'AAM aircraft':'AAM 비행체',items:[]},
    {id:'runway',label:en?'Fixed wing':'고정익',items:[]},
    {id:'lab',label:en?'My designs':'내 설계',items:[]},
  ];
  const read=async(opens,family)=>{
    const task=tasks.find(t=>t.open&&t.item?.opens===opens);
    if(!task)return;
    const deadline=AbortSignal.timeout(6000);
    const response=await request(flightCatalogUrl(family),{signal:signal?AbortSignal.any([signal,deadline]):deadline});
    if(!response.ok)return;
    const {models,sites:listed,vertiport_sites:ports}=await response.json();
    if(!Array.isArray(models)||signal?.aborted)return;
    if(family==='multirotor')sites=Array.isArray(ports)?[...(listed??[]),...ports]:listed;
    const seen=new Set();
    for(const model of models){
      const owned=family==='multirotor'&&model?.electric_design===true&&labId(model.id);
      const allowed=look=>owned
        ?look.preview_url==='/api/v1/flight-lab/models/'+model.id+'.png'&&look.model_url==='/api/v1/flight-lab/models/'+model.id+'.glb'
        :look.preview_url.startsWith('/visual-assets/aircraft/civilian/');
      if(typeof model?.id!=='string'||!model.id.trim()||seen.has(model.id)
        ||typeof model.name!=='string'||!model.name.trim()||typeof model.preview_url!=='string'
        ||!allowed(model))continue;
      seen.add(model.id);
      const group=groups[owned?3:family==='conventional'?2:model.aam_practice?1:0];
      const hint=family==='conventional'?(en?'Runway takeoff':'활주 이륙'):
          (en?'Vertical takeoff and landing':'수직 이착륙');
      const looks=Array.isArray(model.exteriors)&&model.exteriors.length?model.exteriors:[model];
      for(const look of looks){
        if(!look)continue;
        const name=en?look.name_en||look.name:look.name;
        if(typeof name!=='string'||!name.trim()||typeof look.preview_url!=='string'||
           !allowed(look))continue;
        group.items.push({task,modelId:model.id,exterior:look.exterior,name,hint,homeOnly:family==='conventional',
          purpose:en?model.purpose_en:model.purpose,preview:look.preview_url,modelUrl:look.model_url??model.model_url,
          keywords:[name,name.replace(/^KP2/,'KP-2'),model.id,model.id==='kp2_mini'?'KP-2 Mini KP2 Mini 목재':'',
            group.label,hint,model.aam_practice?'AAM 조종 연습 AAM practice':''].filter(Boolean).join(' ')});
      }
    }
  };
  // Keep available families if one site cannot be read.
  await Promise.allSettled([read('drone_flight','multirotor'),read('drone_conventional','conventional')]);
  const ready=[groups[3],...groups.slice(0,3)].filter(group=>group.items.length);
  return !signal?.aborted&&ready.length?{
    title:en?'Choose an aircraft':'기체 선택',
    placeholder:en?'Search aircraft or tasks':'기체 또는 작업 검색',
    groups:ready,
    places:placeChoices(sites,en),
  }:null;
}
