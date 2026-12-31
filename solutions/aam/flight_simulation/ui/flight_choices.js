import {labId} from '../../../../platform/web/shell/flight_lab_link.js';
import {conceptName,craftName} from '../../integrated_operations/ui/planning/single_flight_aircraft.js';

// A small projection of the same catalog that the selected flight will validate again.
// Neither a flight, a 3D viewer nor a control connection is started here.
// `site`: a listed flying place of the rotor aircraft (the home field without it).
export function flightCatalogUrl(family,site){
  const url='/api/v1/drone/config'+(family==='multirotor'?'?include_aam=true':'?family='+family);
  return site&&family==='multirotor'?url+'&site='+encodeURIComponent(site):url;
}

// The first visit begins with KP2A at the Jamsil vertiport. There the KP-2 line flies from its gate with the change to
// cruise (vehicle_vdt); at every other place it practises vertical flight like the rest of the shelf.
export const FIRST_PLACE='vertiport_vp002';
const FIRST_MODEL='kp2a';

// How an aircraft is flown (DESIGN 2.3). An aircraft that cannot be flown one way is grey there and says why.
const WAYS=[['free','자유 비행','Free flight'],['plan','계획 비행','Planned flight'],['together','동시 접속 비행','Shared flight']];
const LIMITS={free:['계획 비행 전용','Planned flight only'],plan:['계획 비행 미지원','No planned flight'],together:['KP-2A, KP-2A 스키드 전용','KP-2A and KP-2A Skid only']};
const PLANNED=new Set(['kp2a','projectairsim_airtaxi','joby_s4','amvlab_evtol']);
export const TOGETHER_URL='/api/v1/uam/vehicle-twin/vdt/together';
const PLAN_OPTIONS_URL='/api/simulation/plans/options';
export const NICKNAME_KEY='aerodt.together.nickname';
export const NICKNAME_MAX=20;
// What was chosen last in this browser: the way and the aircraft, a design of one's own also by its name, because every
// save of it has another id. The place has a name of its own, the room keeps it too.
const CHOICE_KEY='aerodt.flight.choice.v1';
function kept(storage){
  try{
    const saved=JSON.parse((storage??globalThis.localStorage)?.getItem(CHOICE_KEY)??'null');
    return saved&&typeof saved==='object'?{way:String(saved.way??''),modelId:String(saved.modelId??''),
      ...(typeof saved.exterior==='string'?{exterior:saved.exterior}:{}),...(typeof saved.name==='string'?{name:saved.name}:{})}:null;
  }catch{return null;}
}
function keep(value,storage){
  try{(storage??globalThis.localStorage)?.setItem(CHOICE_KEY,JSON.stringify(value));}catch{/* not kept */}
}
export function rememberedNickname(storage){
  try{return String((storage??globalThis.localStorage)?.getItem(NICKNAME_KEY)??'').slice(0,NICKNAME_MAX);}catch{return '';}
}
export function rememberNickname(value,storage){
  const name=String(value??'').replace(/\s+/gu,' ').trim().slice(0,NICKNAME_MAX);
  try{(storage??globalThis.localStorage)?.setItem(NICKNAME_KEY,name);}catch{/* not kept */}
  return name;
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
  const first=listed.some(site=>site.id===FIRST_PLACE)?FIRST_PLACE:home;
  return {
    title:en?'Choose a place':'장소 선택',home,
    fieldTitle:en?'Airfield and Seoul landmarks':'비행장과 서울 명소',
    portArea:area=>({'수도권':'수도권 버티포트','Seoul Area':'Seoul vertiports','Seoul area':'Seoul vertiports'})[area]??area,
    restriction:en?'Vertical takeoff aircraft only':'수직 이착륙 기체 전용',
    selected:listed.some(site=>site.id===kept)?kept:first,
    remember:id=>rememberPlace(id,storage),
    items:listed.map(site=>{
      const name=en?site.name_en||site.name:site.name,area=placeArea(site,en);
      const label=(en?site.short_en:site.short)||name;
      return {id:site.id,name,area,vertiport:site.vertiport,longitude:site.longitude,latitude:site.latitude,preview:placePreview(site),
        label:site.vertiport?label.replace(/\s+(?:버티포트|Vertiport)$/i,''):label,
        hint:[area,site.vertiport,en?site.highlight_en:site.highlight].filter(Boolean).join(', ')};
    }),
  };
}

// The AAM line-up in the order of its shelf; an aircraft that is not named here stands at its end.
const AAM_ORDER=['kp2a','projectairsim_airtaxi','joby_s4','amvlab_evtol','volocity'];
export const aamPlace=id=>{const at=AAM_ORDER.indexOf(id);return at<0?AAM_ORDER.length:at;};
// A slow line keeps the list waiting. Given up too soon, KP-2A would be missing and another aircraft stand in its place.
const CATALOG_WAIT_MS=20000;
export async function loadFlightChoices(tasks,language,signal,request=globalThis.fetch,storage){
  if(signal?.aborted)return null;
  const en=language==='en',word=pair=>pair[en?1:0];
  let sites=null;
  const groups=[
    {id:'lab',label:en?'My designs':'내 설계',items:[]},
    {id:'aam',label:'AAM',items:[]},
    {id:'vertical',label:en?'Drones':'드론',items:[]},
    {id:'runway',label:en?'Fixed wing':'고정익',items:[]},
  ];
  const [lab,aam,vertical,runway]=groups;
  const answer=async url=>{
    const deadline=AbortSignal.timeout(CATALOG_WAIT_MS);
    const response=await request(url,{signal:signal?AbortSignal.any([signal,deadline]):deadline});
    return response.ok?response.json():null;
  };
  const read=async(opens,family)=>{
    const task=tasks.find(t=>t.open&&t.item?.opens===opens);
    if(!task)return;
    const {models,sites:listed,vertiport_sites:ports}=await answer(flightCatalogUrl(family))??{};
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
      const group=owned?lab:family==='conventional'?runway:model.aam_practice?aam:vertical;
      const hint=family==='conventional'?(en?'Runway takeoff':'활주 이륙'):
          (en?'Vertical takeoff and landing':'수직 이착륙');
      // The KP-2 line has the VDT flight at Jamsil, and is the only one that flies together with others.
      const vdt=family==='multirotor'&&model.dynamics?.engine==='vdt_jsbsim'&&model.aam_practice?model.dynamics.model:null;
      const looks=Array.isArray(model.exteriors)&&model.exteriors.length?model.exteriors:[model];
      for(const look of looks){
        if(!look)continue;
        const written=en?look.name_en||look.name:look.name,name=owned||typeof written!=='string'?written:craftName(written,language);
        if(typeof name!=='string'||!name.trim()||typeof look.preview_url!=='string'||
           !allowed(look))continue;
        const plan=owned||PLANNED.has(model.id)?model.id+(look.exterior==='skid'?'_skid':''):null;
        group.items.push({task,modelId:model.id,exterior:look.exterior,name,hint,homeOnly:family==='conventional',
          plan,vdt:vdt?{id:vdt,exterior:look.exterior}:null,
          limits:{plan:plan?'':word(LIMITS.plan),together:vdt?'':word(LIMITS.together)},
          facts:{span:model.span_m,mass:model.mass_kg,rotors:model.dynamics?.rotor_count,minutes:model.endurance_minutes},
          purpose:en?model.purpose_en:model.purpose,preview:look.preview_url,modelUrl:look.model_url??model.model_url,
          keywords:[name,name.replace(/^KP-2/,'KP2'),model.id,model.id==='kp2_mini'?'KP-2 Mini KP2 Mini 목재':'',
            group.label,hint,model.aam_practice?'AAM 조종 연습 AAM practice':''].filter(Boolean).join(' ')});
      }
    }
  };
  // Keep available families if one site cannot be read.
  await Promise.allSettled([read('drone_flight','multirotor'),read('drone_conventional','conventional')]);
  aam.items=aam.items.map((item,index)=>[item,index]).sort((a,b)=>aamPlace(a[0].modelId)-aamPlace(b[0].modelId)||a[1]-b[1]).map(([item])=>item);
  const ready=groups.filter(group=>group.items.length);
  if(signal?.aborted||!ready.length)return null;
  const items=()=>ready.flatMap(group=>group.items);
  const planTask=tasks.find(t=>t.open&&t.item?.opens==='flight_plan');
  const togetherTask=tasks.find(t=>t.open&&t.item?.opens==='vehicle_vdt'&&t.panel==='together');
  const vdtTask=tasks.find(t=>t.open&&t.item?.opens==='vehicle_vdt'&&!t.panel);
  const offered={free:true,plan:Boolean(planTask),together:Boolean(togetherTask&&items().some(item=>item.vdt))};
  const last=kept(storage);
  let concepts=null;
  const choices={
    title:en?'Choose an aircraft':'기체 선택',
    placeholder:en?'Search aircraft or tasks':'기체 또는 작업 검색',
    groups:ready,
    places:placeChoices(sites,en,storage),
    ways:WAYS.filter(([id])=>offered[id]).map(([id,...names])=>({id,label:word(names)})),
    way:last&&offered[last.way]?last.way:'free',
    // What the shelf opens with: the last choice, KP2A on a first visit.
    first:items().find(item=>last&&item.modelId===last.modelId&&item.exterior===last.exterior)
      ??items().find(item=>last&&item.modelId===last.modelId)??lab.items.find(item=>last&&item.name===last.name)
      ??items().find(item=>item.modelId===FIRST_MODEL)??ready[0].items[0],
    // A concept aircraft chosen last stands in no line-up: it is asked for like one that a search found.
    wish:last?.way==='plan'&&!items().some(item=>item.modelId===last.modelId||item.name===last.name)?{modelId:last.modelId,concept:true}:undefined,
    remember:(way,item)=>keep({way,modelId:item.modelId,...(item.exterior?{exterior:item.exterior}:{}),
      ...(lab.items.includes(item)?{name:item.name}:{})},storage),
    // Which installed screen a way of flying an aircraft from a place opens.
    taskFor:(way,item,place)=>way==='plan'?planTask:way==='together'?togetherTask
      :item.vdt&&vdtTask&&(place??FIRST_PLACE)===FIRST_PLACE?vdtTask:item.task,
    limitOf:(way,item)=>item.limits?.[way]??'',
    // The same for whoever comes without the shelf (an address, a reload): the last choice where it belongs to the
    // screen asked for, else the first aircraft that does.
    opening(way,opens){
      const placeFor=item=>opens==='vehicle_vdt'?FIRST_PLACE:item.homeOnly?choices.places?.home:choices.places?.selected;
      const item=[choices.first,...items()].find(one=>!choices.limitOf(way,one)&&choices.taskFor(way,one,placeFor(one))?.item?.opens===opens);
      if(!item)return null;
      const site=placeFor(item);
      return {modelId:item.modelId,exterior:item.exterior,modelUrl:item.modelUrl,name:item.name,preview:item.preview,way,
        ...(site?{site}:{}),...(item.vdt?{vdt:item.vdt}:{}),...(way==='together'?{nickname:rememberedNickname(storage)}:{})};
    },
    togetherPlace:FIRST_PLACE,
    together:{
      label:en?'Nickname':'닉네임',max:NICKNAME_MAX,value:rememberedNickname(storage),
      remember:value=>rememberNickname(value,storage),
      title:en?'Departure stands':'출발 주기장',
      free:count=>en?(count===1?'1 free stand':count+' free stands'):'빈 주기장 '+count+'곳',
      summary:async stop=>{
        const response=await request(TOGETHER_URL,{signal:stop});
        if(!response.ok)throw new Error('HTTP '+response.status);
        const body=await response.json();
        return {count:Number(body.count)||0,capacity:Number(body.capacity)||0,pilots:Array.isArray(body.pilots)?body.pilots:[]};
      },
      say:summary=>!summary?(en?'Connection not checked':'접속 확인 불가')
        :summary.capacity&&summary.count>=summary.capacity?(en?'No free stand':'빈 주기장 없음')
        :en?(summary.count===1?'1 online':summary.count+' online'):'접속 '+summary.count+'명',
    },
    // The planned flight's own list is read when that way is chosen: its concept aircraft, and which designs it can fly.
    conceptTitle:en?'Concept aircraft':'개념 기체',
    concepts:()=>concepts??=(async()=>{
      const options=await answer(PLAN_OPTIONS_URL).catch(()=>null);
      const planned=Array.isArray(options?.visual_models)?options.visual_models:null;
      if(!planned){concepts=null;return [];}
      const known=new Map(planned.map(model=>[model.id,model]));
      for(const item of items())if(item.plan&&!known.has(item.plan)){item.plan=null;item.limits.plan=word(LIMITS.plan);}
      const shown=new Set(items().map(item=>item.plan).filter(Boolean));
      return planned.filter(model=>!shown.has(model.id)&&model.electric_design!==true&&/^[a-z0-9_]{1,64}$/.test(model.id??''))
        .map(model=>{
          const name=conceptName(model.name,language,model.id);
          return {task:planTask,modelId:model.id,name,concept:true,plan:model.id,limits:{plan:'',free:word(LIMITS.free),together:word(LIMITS.together)},
            preview:'/visual-assets/aircraft/civilian/'+model.id+'/practice.webp',
            hint:en?'Planned flight':'계획 비행',keywords:[name,model.name,model.id,en?'Concept aircraft':'개념 기체'].join(' ')};
        });
    })(),
  };
  return choices;
}
