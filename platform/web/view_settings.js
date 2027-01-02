// What a person chose about the picture, once for the whole program: the look of the scene, the buildings, what is
// marked in it, how large names are written, which readouts a flight shows, and the wind a flight starts in.
//
// Until 2026-12-30 every page kept its own (the owner: "시뮬레이션 운영 모드 둘다 다른게 많던데, 그런 날씨 조정도 다
// 맞춰주고"): the map under five names, the flight rooms under others or nowhere, so that what was hidden on one page
// stood on the next. Now there is one record. Whoever draws something reads it here and is told when it changes, and
// every control that changes it changes it for every page, in the way of the sound (shell/sound/sound_settings.js).
//
// Kept elsewhere, because they are one for every page already: the sound, the theme, the language, the motion of the
// screen, the way of 추적. Never kept, by the operator's choice of 2026-11-19: which ground, picture and city the map
// opens with (browser_display_settings.js OPENING_CHOICES).

export const VIEW_KEY='aerodt.view.v1';
// The look keeps the name it always had, so what was chosen before stays chosen.
export const LOOK_KEY='aerodt.scene-look.v1';

const flag=value=>typeof value==='boolean';
const within=(low,high)=>value=>typeof value==='number'&&Number.isFinite(value)&&value>=low&&value<=high;
const among=(...ids)=>value=>ids.includes(value);
// Every field: what stands until somebody chooses, and what counts as a choice. `null` is "nobody chose": then whoever
// draws it decides (the size of names by the display, the wind by the aircraft, the readouts by whether it flies).
const GROUPS=Object.freeze({
  // Under 35 % the photographed city is no longer drawn (building_streaming.js), so a fainter one is not offered.
  buildings:{shown:[true,flag],opacity:[.9,within(.35,1)]},
  marks:{all:[true,flag],ports:[true,flag],portLabels:[true,flag],lights:[true,flag],routes:[true,flag],routeLabels:[true,flag],
    aircraft:[true,flag],labels:[true,flag],status:[true,flag],paths:[true,flag],passengers:[true,flag],places:[true,flag],airspace:[false,flag]},
  names:{percent:[null,within(80,200)]},
  panes:{metrics:[null,flag],mapInset:[null,flag],conditions:[null,flag]},
  wind:{speed:[null,within(0,15)],from:[null,within(0,360)],randomFrom:[false,flag],kind:[null,among('steady','gust','veer','natural','turbulence')]},
});
export const VIEW_START=Object.freeze(Object.fromEntries(Object.entries(GROUPS).map(([group,fields])=>
  [group,Object.freeze(Object.fromEntries(Object.entries(fields).map(([name,[start]])=>[name,start])))])));
export const BUILDING_OPACITY=Object.freeze({min:.35,max:1,step:.05,start:VIEW_START.buildings.opacity});

const record=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:null;
function readRecord(storage,key){
  try{return record(JSON.parse(storage?.getItem(key)??'null'));}catch{return null;/* an unreadable choice is no choice */}
}
// Only what is a choice of a field that exists.
function chosen(source){
  const kept={};
  for(const [group,fields] of Object.entries(GROUPS)){
    const from=record(source?.[group]);
    if(!from)continue;
    for(const [name,[,valid]] of Object.entries(fields))if(valid(from[name]))(kept[group]??={})[name]=from[name];
  }
  return kept;
}

// What the pages kept before there was one record. Read once, the first time; the old names are then left alone.
export function formerChoices(storage){
  const found={},put=(group,values)=>{
    for(const [name,value] of Object.entries(values))if(value!==undefined&&value!==null)(found[group]??={})[name]=value;
  };
  const map=readRecord(storage,'aerodt.map-display.v1'),buildings=record(map?.sources?.buildings);
  if(buildings)put('buildings',{shown:buildings.enabled,
    opacity:within(0,1)(buildings.opacity)?Math.max(BUILDING_OPACITY.min,buildings.opacity):undefined});
  put('marks',{places:map?.toggles?.['place-names']});
  const marks=readRecord(storage,'aerodt.uam-display.v1');
  if(marks){
    put('marks',marks);
    // One switch for all names, before there were three.
    for(const name of ['portLabels','routeLabels'])if(!flag(marks[name])&&flag(marks.labels))put('marks',{[name]:marks.labels});
  }
  const read=key=>{try{return storage?.getItem(key)??null;}catch{return null;}};
  const airspace=read('aerodt.airspace'),percent=read('aerodt.label-scale');
  if(airspace!==null)put('marks',{airspace:airspace==='1'});
  if(percent!==null&&percent!=='')put('names',{percent:Math.round(Number(percent)/10)*10});
  // A planned flight kept its wind with its route: still air is what it started from, not a choice.
  const plan=readRecord(storage,'aerodt.single.plan.v1');
  if(Number(plan?.wind_mps)>0)put('wind',{speed:Number(plan.wind_mps),from:Number(plan.wind_from)});
  return chosen(found);
}
// The flight rooms' own look counts only for somebody who never chose one on the map: the map must not turn dark
// because a night was once tried in a room.
function readLook(storage){
  // How the sky is drawn (표현) and the smoothing of far edges are the system's since 2026-12-30: an old choice is let go.
  const {schema_version,station,style,softEdges,...look}=readRecord(storage,LOOK_KEY)??readRecord(storage,'aerodt.drone.look')??{};
  return look;
}

export class ViewSettings{
  constructor({storage=null}={}){
    this.storage=storage;
    this.watchers=new Set();
    const saved=readRecord(storage,VIEW_KEY);
    this.kept=saved?chosen(saved):formerChoices(storage);
    this.look=readLook(storage);
    this.compose();
    if(!saved&&Object.keys(this.kept).length)this.write(VIEW_KEY,this.kept);
  }

  // Everything, with what stands where nobody chose. The look holds only what was chosen: a picture's own start is the
  // renderer's (scene_look.js DEFAULT_SCENE_LOOK).
  compose(){
    const value={look:Object.freeze({...this.look})};
    for(const group of Object.keys(GROUPS))value[group]=Object.freeze({...VIEW_START[group],...this.kept[group]});
    this.value=Object.freeze(value);
  }
  write(key,value){try{this.storage?.setItem(key,JSON.stringify(value));}catch{/* still in force in this tab */}}

  // Change some of it: {buildings:{shown:false}}. `null` gives a field back to whoever draws it. Everyone watching hears
  // of it inside this call.
  set(change={}){
    const changed=[];
    for(const [group,values] of Object.entries(change)){
      if(group==='look'){
        const next={...this.look};
        for(const [name,value] of Object.entries(values))if(value===null||value===undefined)delete next[name];else next[name]=value;
        delete next.station;
        if(JSON.stringify(next)===JSON.stringify(this.look))continue;
        this.look=next;changed.push(group);
        this.write(LOOK_KEY,next);
        continue;
      }
      const fields=GROUPS[group],next={...this.kept[group]};
      if(!fields)continue;
      for(const [name,value] of Object.entries(values)){
        if(!fields[name])continue;
        if(value===null)delete next[name];
        else if(fields[name][1](value))next[name]=value;
      }
      // Choosing a bearing (also from another page) or still air cancels the departure draw.
      if(group==='wind'&&next.randomFrom&&values.randomFrom!==true&&
         (next.speed===0||fields.from[1](values.from)))delete next.randomFrom;
      if(JSON.stringify(next)===JSON.stringify(this.kept[group]??{}))continue;
      this.kept={...this.kept,[group]:next};changed.push(group);
    }
    if(!changed.length)return this.value;
    if(changed.some(group=>group!=='look'))this.write(VIEW_KEY,this.kept);
    this.compose();
    for(const tell of [...this.watchers]){
      try{tell(this.value,changed);}catch(error){globalThis.reportError?.(error);/* one listener's trouble is not the others' */}
    }
    return this.value;
  }

  // Called with (value, changed groups) on every change. Returns what stops it.
  watch(tell){this.watchers.add(tell);return()=>this.watchers.delete(tell);}

  // A page whose weather is what was observed, not what was chosen (실시간 모니터링), has these fields of the look to
  // itself: they are neither kept nor told to the others, and the others' do not reach it. All else is the one record.
  own(fields){
    const mine={},watchers=new Set(),store=this;
    const others=look=>Object.fromEntries(Object.entries(look).filter(([name])=>!fields.includes(name)));
    return {
      get value(){return {...store.value,look:{...others(store.value.look),...mine}};},
      set(change={}){
        const {look,...rest}=change;
        let told=false;
        for(const name of fields)if(look&&Object.hasOwn(look,name)){
          if(look[name]===null||look[name]===undefined)delete mine[name];else mine[name]=look[name];
          told=true;
        }
        const shared=look?others(look):{};
        if(Object.keys(shared).length)rest.look=shared;
        if(told)for(const tell of [...watchers])tell(this.value,['look']);
        store.set(rest);
        return this.value;
      },
      // What was observed: in force here at once, a choice of nobody, and nobody is told.
      hold(look){for(const name of fields)if(look[name]===undefined)delete mine[name];else mine[name]=look[name];},
      watch(tell){
        const pass=(_value,changed)=>tell(this.value,changed),stop=store.watch(pass);
        watchers.add(tell);
        return()=>{stop();watchers.delete(tell);};
      },
    };
  }
}

// The one record of the page: the same object for everyone who asks with the same document, or with the same storage
// where a check has only that.
const pages=new WeakMap();
export function viewSettingsOf(document=globalThis.document,storage){
  let kept=storage;
  if(kept===undefined){try{kept=document?.defaultView?.localStorage??globalThis.localStorage??null;}catch{kept=null;}}
  const key=kept??document;
  if(!key||typeof key!=='object')return new ViewSettings({storage:kept});
  let settings=pages.get(key);
  if(!settings)pages.set(key,settings=new ViewSettings({storage:kept}));
  return settings;
}
