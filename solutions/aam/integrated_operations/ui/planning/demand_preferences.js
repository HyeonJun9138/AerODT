// Browser-local form preferences, never a saved simulation or server state.
const KEY='aerodt.uam.demand_preferences.v1';
const fields=['scope','excluded','broken','range','demand','weights','operating','seed','fleet','manual','schedule_planning'];
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function selected(state){return Object.fromEntries(fields.filter(k=>state[k]!==undefined).map(k=>[k,state[k]]));}
export function installDemandPreferences(panel,defaults,storage){
 try{storage??=globalThis.localStorage;}catch{}
 let state=defaults;
 const read=()=>{
  const saved=JSON.parse(storage?.getItem(KEY)??'null');
  return saved?.version===1&&object(saved.values)?saved.values:null;
 };
 let atOpening=null;
 try{
  const values=read();
  if(values){
   atOpening=values;
   for(const key of fields){
    const value=values[key];
    if(['scope','excluded','broken'].includes(key)){
     if(Array.isArray(value)&&value.every(x=>typeof x==='string'))state={...state,[key]:value};
    }else if(key==='range'){
     if(object(value)&&[value.min,value.max].every(x=>typeof x==='string'||typeof x==='number'))state={...state,range:{min:value.min,max:value.max}};
    }else if(object(value))state={...state,[key]:{...(defaults[key]??{}),...value}};
   }
  }
 }catch{/* Malformed/blocked storage must not prevent opening the planner. */}
 // Retain the fleet, hours, links and any valid percentage when upgrading
 // an older passenger-count form. Removed inputs cannot affect a new run.
 if(defaults.demand.mode==='capacity'){
  const pct=state.demand.capacity_pct;
  state={...state, demand:{...defaults.demand, capacity_pct:Number.isInteger(pct)&&pct>=1&&pct<=100?pct:defaults.demand.capacity_pct},
   operating:{start:state.operating.start,end:state.operating.end},weights:{}};
 }
 // Another window of this planner, or another tab, keeps its choices in the same place. A panel writes only what was
 // changed in it: a late answer that fills in one field here never puts an older choice of the others back.
 const texts=values=>Object.fromEntries(Object.entries(values).map(([key,value])=>[key,JSON.stringify(value)]));
 let previous={...texts(selected(state)),...(atOpening?texts(selected(atOpening)):{})};
 Object.defineProperty(panel,'state',{configurable:true,enumerable:true,get:()=>state,set:next=>{
  state=next;
  try{
   const values=selected(next),written=texts(values);
   const changed=fields.filter(key=>written[key]!==previous[key]);
   if(!changed.length)return;
   let kept=null;try{kept=read();}catch{/* Unreadable: written anew. */}
   if(kept){
    kept=selected(kept);
    for(const key of changed)if(values[key]===undefined)delete kept[key];else kept[key]=values[key];
   }
   storage?.setItem(KEY,JSON.stringify({version:1,values:kept??values}));previous=written;
  }catch{/* The current form remains usable when storage is unavailable. */}
 }});
}
