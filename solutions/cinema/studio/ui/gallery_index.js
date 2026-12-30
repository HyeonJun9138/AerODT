// What the model page reads from the library's index (visual_assets/gallery_index.json) and how it words it.
// Pure: no page, no network, so the tests can read the same lists the page shows.
export const INDEX_URL='/visual-assets/gallery_index.json';
export const GROUP_LABELS=Object.freeze({uam:'AAM 기체',drone:'드론',aircraft:'항공기',satellite:'위성',people:'사람',
  facility:'시설과 소품',military:'군용',lab:'내 설계'});
export const ALL='all';

// Only the signed-in user's current revisions enter this page's in-memory index.
// A saved draft can be inspected in the studio before it meets the flight criteria.
export function withPersonalAircraft(index,models){
  const owned=(Array.isArray(models)?models:[]).filter(m=>/^lab_[0-9a-f]{24}$/.test(m?.id)
    &&m.model_url==='/api/v1/flight-lab/models/'+m.id+'.glb'&&m.preview_url==='/api/v1/flight-lab/models/'+m.id+'.png');
  if(!owned.length)return index;
  const assets=owned.map(m=>({
    group:'lab',id:m.id,title:m.name,set:'AAM 설계',metres:true,extent_m:m.extent_m,forward:'+X',
    provider:'AerODT 설계',rights:{label:'내 설계'},public:false,thumbnail:m.preview_url,ready:m.ready,
    spin:{nodes:m.propellers},motion:{tilt:(m.tilt?.nodes??[]).map(({name,axis,sign})=>({node:name,axis,sign}))},
    variants:[{id:m.id,label:'R'+m.revision,uri:m.model_url,clips:[]}],
  }));
  // After the published AAM aircraft, as the choice of an aircraft on 임무 생성 has them.
  const at=index.groups.indexOf('uam')+1;
  return {...index,groups:[...index.groups.slice(0,at),'lab',...index.groups.slice(at)],assets:[...index.assets,...assets]};
}

// The part of the index one home domain's Library shows: the groups it names, in the index's own order, and their
// models. No groups named: the whole index.
export function scopeIndex(index,groups){
  if(!index||!Array.isArray(groups)||!groups.length)return index;
  const wanted=new Set(groups);
  return {...index,groups:(index.groups??[]).filter(id=>wanted.has(id)),assets:(index.assets??[]).filter(asset=>wanted.has(asset.group))};
}

const matches=(asset,words,name)=>{
  const text=`${asset.title} ${name} ${asset.id} ${asset.set??''}${asset.group==='lab'?' '+GROUP_LABELS.lab:''}`.toLowerCase();
  const clean=s=>s.replace(/[-_‑]/gu,'');
  const compact=clean(text);
  return words.every(word=>text.includes(word)||(clean(word)&&compact.includes(clean(word))));
};
// The groups to list, in the index's own order, each with the models that pass the search. Empty groups are left out.
// nameOf: the name the page shows a model under (model_names.js), searched as well as the index's own.
export function listGroups(index,{query='',group=ALL,nameOf=()=>''}={}){
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (index?.groups??[]).filter(id=>group===ALL||group===id).map(id=>({id,label:GROUP_LABELS[id]??id,
    assets:(index.assets??[]).filter(asset=>asset.group===id&&matches(asset,words,nameOf(asset)))})).filter(entry=>entry.assets.length>0);
}
export function groupCounts(index){
  const counts=Object.fromEntries((index?.groups??[]).map(id=>[id,0]));
  for(const asset of index?.assets??[])if(asset.group in counts)counts[asset.group]+=1;
  return counts;
}
export const findAsset=(index,id)=>(index?.assets??[]).find(asset=>asset.id===id)??null;
// The model shown first: the one asked for, else the lab's own airframe, else the first in the list.
export function firstAsset(index,wanted){
  return findAsset(index,wanted)??findAsset(index,'kp2a')??index?.assets?.[0]??null;
}
export const findVariant=(asset,id)=>asset?.variants?.find(variant=>variant.id===id)??asset?.variants?.[0]??null;

const number=new Intl.NumberFormat('ko-KR');
export const formatCount=value=>Number.isFinite(value)?number.format(value):'—';
export function formatBytes(bytes){
  if(!Number.isFinite(bytes))return '—';
  return bytes>=1e6?`${(bytes/1e6).toFixed(1)} MB`:`${Math.max(1,Math.round(bytes/1e3))} KB`;
}
// Three lengths in metres, largest first, at a precision that suits their size.
export function formatSize(sizes){
  if(!Array.isArray(sizes)||!sizes.every(Number.isFinite))return '—';
  const digits=sizes[0]>=100?0:sizes[0]>=10?1:2;
  return `${sizes.map(value=>value.toFixed(digits)).join(' × ')} m`;
}
export const formatPercent=value=>`${Math.round(value*100)}%`;
export const formatStops=value=>`${value>0?'+':value<0?'−':''}${Math.abs(value).toFixed(1)} EV`;

// The sizes a still can be saved at. The first follows the view, the rest are fixed.
export function stillSizes(viewWidth,viewHeight){
  const even=value=>Math.max(2,Math.round(value/2)*2);
  return [
    {id:'view',label:'화면 크기',width:even(viewWidth),height:even(viewHeight)},
    {id:'view2',label:'화면 2배',width:even(viewWidth*2),height:even(viewHeight*2)},
    {id:'fhd',label:'1920 × 1080',width:1920,height:1080},
    {id:'uhd',label:'3840 × 2160 (4K)',width:3840,height:2160},
    {id:'uhd2',label:'7680 × 4320 (8K)',width:7680,height:4320},
    {id:'square',label:'4096 × 4096',width:4096,height:4096},
    {id:'portrait',label:'2160 × 3840 (9:16)',width:2160,height:3840},
    {id:'wide',label:'3840 × 1600 (2.4:1)',width:3840,height:1600},
  ];
}
export const FILM_SIZES=Object.freeze([
  {id:'hd',label:'1280 × 720',width:1280,height:720},
  {id:'fhd',label:'1920 × 1080',width:1920,height:1080},
  {id:'uhd',label:'3840 × 2160 (4K)',width:3840,height:2160},
  {id:'square',label:'1080 × 1080',width:1080,height:1080},
]);
// Samples a still or a film frame is drawn with.
export const STILL_QUALITY=Object.freeze({fast:{label:'빠르게',samples:4},standard:{label:'표준',samples:32},fine:{label:'정밀',samples:128},best:{label:'최고',samples:512}});
export const FILM_QUALITY=Object.freeze({standard:{label:'표준',samples:8},fine:{label:'정밀',samples:24}});

// A stored file is found again by the model's name (model_names.js modelName) and what it is.
export function fileName(name,parts,extension){
  const safe=text=>String(text).replace(/[^\p{L}\p{N}-]+/gu,'_').replace(/^_+|_+$/g,'');
  return ['AerODT',name||'model',...parts].map(safe).filter(Boolean).join('_')+'.'+extension;
}
