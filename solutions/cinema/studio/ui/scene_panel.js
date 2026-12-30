// The one panel of Cinema: 장면 (where the model stands; for a flight film, from where to where), 빛, 동작.
// It holds the controls and shows what is set. What a press means is said by the page (model_gallery_studio.js).
import {buildElement,updateReadout,updateField,updateAttribute} from '../../../../platform/web/dom_builder.js';
import {button,empty,picker,segmented,sidePanel,slider,tiles,toggle} from '../../../../platform/web/design_system/parts.js';
import {sceneLookSetting} from '../../../../platform/web/scene_look_settings.js';
import {sceneLook,skyConditions} from '/visualization/scene_look.js';
import {FILM_CHOICES} from './film_weather.js';
import {HOVER_SHARE} from './stage_sound.js';
import {MOTOR_EFFECTS} from './motor_effect.js';
import {SPACE_REGIONS,regionFor} from './space_sets.js';
import {formatCount,formatPercent,formatStops} from './gallery_index.js';
import {clipName} from './model_names.js';
import {LIGHT_NAMES,PLACES,PLAIN_LIGHTS,SPACE_NAMES,STUDIO_LIGHTS,outdoors,pictureOf,placeOf,plain} from './places.js';

const degrees=value=>`${Math.round(value)}°`;
const LIGHTS=[
  ['exposure','밝기',-2,2,.1,formatStops],['azimuth','빛 방향',-180,180,1,degrees],
  ['environment','주변 빛',0,2.5,.05,formatPercent],['key','주광',0,2.5,.05,formatPercent],
  ['shadow','그림자 짙기',0,1,.05,formatPercent],['softness','그림자 번짐',0,1,.05,formatPercent],['bloom','빛 번짐',0,1,.05,formatPercent],
];
const SKY=[['horizon','배경 높이',-40,40,'%'],['skyRoll','배경 기울기',-90,90,'°'],['starLight','별빛',0,150,'%'],['cloudCover','구름 농도',0,100,'%']];
const TONE_NAMES=[['aces','영화'],['agx','부드럽게'],['neutral','원래 색']];
const ALTITUDES=[150,400,900,1600];

export class ScenePanel{
  constructor({document,host,page,onToggle}){
    Object.assign(this,{document,page});
    const h=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.sections=new Map();
    this.side=sidePanel(document,host,{id:'cinema-panel',title:'장면',value:'place',onTab:id=>this.show(id),onToggle,
      // It stands open where the stage has room beside it.
      open:!document.defaultView?.matchMedia?.('(max-width: 1439px)')?.matches,
      tabs:[{id:'place',label:'장소'},{id:'light',label:'빛'},{id:'motion',label:'동작'}]});
    this.root=this.side.root;
    this.pages={place:this.placePage(h),light:this.lightPage(h),motion:this.motionPage(h)};
    this.side.body.append(...Object.values(this.pages));
    this.show('place');
  }
  get tab(){return this.side.tabs.value;}
  show(id){
    this.side.tabs.set(id);
    for(const [key,node] of Object.entries(this.pages))node.hidden=key!==id;
    this.side.body.scrollTop=0;
  }
  section(id,title,...nodes){
    const node=buildElement(this.document,'section',{},title?buildElement(this.document,'h3',{text:title}):null,...nodes);
    this.sections.set(id,node);
    return node;
  }
  shown(id,on){updateField(this.sections.get(id),'hidden',!on);}
  fold(...nodes){
    return buildElement(this.document,'details',{class:'mg-fold'},buildElement(this.document,'summary',{text:'세부'}),
      buildElement(this.document,'div',{class:'mg-fold__body'},...nodes));
  }

  // ---- 장면 ----
  placePage(h){
    const {document,page}=this;
    this.places=tiles(document,{label:'장소',items:PLACES.map(({id,label,picture=id})=>({id,label,image:pictureOf(picture)})),
      onChange:id=>{if(id===this.places.value)return false;page.choosePlace(id);}});
    this.places.root.classList.add('mg-places');
    this.space=picker(document,{label:'배경',options:Object.entries(SPACE_NAMES).map(([value,label])=>({value,label})),onChange:id=>page.chooseLight(id)});
    this.region=picker(document,{label:'지구 지역',options:Object.entries(SPACE_REGIONS).map(([value,[label]])=>({value,label})),onChange:spaceRegion=>page.apply({spaceRegion})});
    this.sky=SKY.map(([key,label,min,max,unit])=>({key,part:slider(document,{label,min,max,unit,onInput:value=>page.apply({[key]:value})})}));
    this.spaceNote=h('p',{class:'mg-note',role:'status',hidden:''});
    const port=(label,change)=>picker(document,{label,onChange:change});
    this.from=port('버티포트',()=>page.portChosen('from'));
    this.placement=port('자리',value=>page.setPlacement(value));
    this.departGate=port('출발 주기장',()=>page.portChosen('departGate'));
    this.to=port('도착',()=>page.portChosen('to'));
    this.arriveGate=port('도착 주기장',()=>{});
    this.altitude=segmented(document,{label:'고도',full:true,size:'s',items:ALTITUDES.map(m=>({id:m,label:`${formatCount(m)} m`})),onChange:altitude=>page.apply({altitude})});
    this.taxiName=h('b',{});
    this.taxiPlay=button(document,{label:'재생',size:'s',press:()=>page.taxiPlay()});
    this.taxiPlace=h('input',{type:'range',class:'adt-range',min:'0',max:'100',step:'.1','aria-label':'지상 이동 위치',oninput:()=>page.taxiTo(Number(this.taxiPlace.value)/100)});
    this.taxi=h('div',{class:'mg-taxi',hidden:''},h('div',{class:'adt-line'},this.taxiName,this.taxiPlay),this.taxiPlace);
    this.mapNote=h('p',{class:'mg-note',role:'status',hidden:''});
    this.retry=button(document,{label:'다시 시도',kind:'soft',press:()=>page.loadPorts()});this.retry.hidden=true;
    this.weather=sceneLookSetting({document,choices:FILM_CHOICES,normalize:sceneLook,conditions:skyConditions,settings:false,extension:{note:''},apply:look=>page.chooseWeather(look)});
    this.shadow=toggle(document,{label:'바닥 그림자',onChange:on=>page.setShadow(on)});
    this.reflection=toggle(document,{label:'바닥 반사',onChange:reflection=>page.apply({reflection})});
    this.shotTime=h('span',{});this.shots=h('ol',{class:'mg-shots'});
    const shots=this.section('shots','구간',this.shots);shots.querySelector('h3').append(this.shotTime);
    return h('div',{class:'mg-page'},this.section('places',null,this.places.root),
      this.section('space',null,this.space.root,this.region.root,this.skyFold=this.fold(...this.sky.map(item=>item.part.root)),this.spaceNote),
      this.section('port',null,this.from.root,this.placement.root,this.departGate.root,this.to.root,this.arriveGate.root,this.altitudeRow=h('div',{class:'mg-stack'},h('span',{class:'mg-label',text:'고도'}),this.altitude.root),this.taxi,this.mapNote,this.retry),
      this.section('air',null,h('div',{class:'mg-air'},this.weather.parts.environment)),
      this.section('ground',null,this.shadow.root,this.reflection.root),shots);
  }
  // A list keeps what was chosen in it as long as that is still there.
  fill(part,items){
    const kept=part.value,next=items.find(item=>item.id===kept)??items[0];
    part.fill(items.map(({id,name})=>({value:id,label:name??id})),next?.id??'');
    part.input.disabled=!items.length;
  }
  fillPorts({ports,links,flight}){
    this.fill(this.from,ports.filter(p=>!flight||links?.[p.id]?.length));
    const origin=this.from.value;
    this.fill(this.to,ports.filter(p=>links?.[origin]?.includes(p.id)));
    for(const [port,gate] of [[this.from,this.departGate],[this.to,this.arriveGate]])this.fill(gate,ports.find(p=>p.id===port.value)?.layout.gates??[]);
    const layout=ports.find(p=>p.id===origin)?.layout;
    this.fill(this.placement,layout?[...layout.gates.map(g=>({id:'gate:'+g.id,name:'주기장 '+g.id})),
      ...layout.fatos.map(f=>({id:'pad:'+f.id,name:/^FATO/i.test(f.id)?f.id:'FATO '+f.id})),...(this.to.value?[{id:'taxi',name:'지상 이동'}]:[])]:[]);
  }
  paintTaxi(move){
    const end=move.metres>=move.path.length,label=end?'다시 재생':move.paused?'재생':'일시정지';
    updateReadout(this.taxiPlay.querySelector('.adt-btn__label')??this.taxiPlay,label);
    const share=Math.round(move.metres/move.path.length*1000)/10;
    if(Number(this.taxiPlace.value)!==share)this.taxiPlace.value=String(share);
    updateReadout(this.taxiName,`${this.departGate.value} → ${move.fato}`);
  }
  paintPlace(){
    const {page}=this,{settings,asset,stage}=page,flight=page.mode==='flight',place=placeOf(settings),open=outdoors(place)||place==='neon';
    const apron=!flight&&place==='apron',city=place==='city'||place==='neon',move=stage?.scenery?.move,hide=(part,on)=>updateField(part.root??part,'hidden',on);
    this.shown('places',!flight);this.places.set(place);
    this.shown('space',!flight&&place==='space');
    if(place==='space'){
      this.space.set(settings.look);this.region.set(regionFor(settings));
      const drawn=Boolean(stage&&settings.look!=='orbit'),galaxy=settings.look==='galaxy';
      hide(this.region,!drawn||galaxy);hide(this.skyFold,!drawn);
      for(const {key,part} of this.sky){part.set(settings[key]);hide(part,key==='cloudCover'&&galaxy);}
      this.say(this.spaceNote,stage?.space?.error?'배경 자료 없음':'');
    }
    const ports=flight||place==='apron'||city;
    this.shown('port',ports);
    this.label(this.from,flight?'출발':'버티포트');
    hide(this.placement,!apron);hide(this.departGate,!flight&&!(apron&&this.placement.value==='taxi'));
    hide(this.to,!flight);hide(this.arriveGate,!flight);
    hide(this.altitudeRow,flight||!city);this.altitude.set(settings.altitude);
    hide(this.taxi,!apron||move?.action!=='taxi');if(!this.taxi.hidden)this.paintTaxi(move);
    const none=ports&&(!page.ports.length||(flight&&!page.network));
    this.say(this.mapNote,none?page.portsAsked?'버티포트 여는 중':'버티포트 자료 수신 실패':page.mapState);hide(this.retry,none?page.portsAsked:!page.mapFailed);
    this.shown('air',flight||open);
    const {time,weather,amount,coverage}=settings;this.weather.reflect({time,weather,coverage,...(amount===null?{}:{amount})});
    this.floor=!flight&&!open&&place!=='space'&&place!=='clear';
    this.shown('ground',this.floor);
    this.shadow.set(settings.shadow>0);this.reflection.set(settings.reflection);
    this.shown('shots',flight&&!page.flightError);
    const key=JSON.stringify([asset?.id,page.shots]);
    if(flight&&this.shotKey!==key){
      this.shotKey=key;
      this.shots.replaceChildren(...page.shots.map(shot=>buildElement(this.document,'li',{class:'adt-line'},buildElement(this.document,'span',{text:shot.label}),buildElement(this.document,'b',{text:`${shot.seconds}초`}))));
      updateReadout(this.shotTime,`${page.shots.reduce((sum,shot)=>sum+shot.seconds,0)}초`);
    }
  }
  say(node,text){updateReadout(node,text??'');updateField(node,'hidden',!text);}
  label(part,text){updateReadout(part.root.firstElementChild??part.root.children[0],text);updateAttribute(part.input,'aria-label',text);}

  // ---- 빛 ----
  lightPage(h){
    const {document,page}=this;
    this.looks=tiles(document,{label:'빛',items:PLAIN_LIGHTS.map(id=>({id,label:LIGHT_NAMES[id],image:pictureOf(id)})),
      onChange:id=>{if(id===this.looks.value)return false;page.chooseLight(id);}});
    this.looks.root.classList.add('mg-places');
    this.lights=new Map(LIGHTS.map(([key,label,min,max,step,format])=>[key,slider(document,{label,min,max,step,format,onInput:value=>page.apply({[key]:value})})]));
    this.occlusion=toggle(document,{label:'틈새 음영',onChange:occlusion=>page.apply({occlusion})});
    this.grid=toggle(document,{label:'바닥 격자',onChange:grid=>page.apply({grid})});
    this.tone=segmented(document,{label:'색감',full:true,size:'s',items:TONE_NAMES.map(([id,label])=>({id,label})),onChange:tone=>page.apply({tone})});
    const row=key=>this.lights.get(key).root;
    return h('div',{class:'mg-page',hidden:''},this.section('looks',null,this.looks.root),this.section('light',null,row('exposure'),row('azimuth')),
      this.fold(row('environment'),row('key'),row('shadow'),row('softness'),row('bloom'),this.occlusion.root,this.grid.root,h('div',{class:'mg-stack'},h('span',{class:'mg-label',text:'색감'}),this.tone.root)),
      button(document,{label:'처음 값으로',icon:'undo',press:()=>page.resetLight()}));
  }
  paintLight(){
    const {settings}=this.page,place=placeOf(settings),list=plain(place)?PLAIN_LIGHTS:place==='studio'?STUDIO_LIGHTS:[];
    this.shown('looks',list.length>0&&this.page.mode!=='flight');this.looks.set(settings.look);
    for(const node of this.looks.root.children)updateField(node,'hidden',!list.includes(node.getAttribute('data-id')));
    for(const [key,part] of this.lights)part.set(settings[key]);
    this.occlusion.set(settings.occlusion);this.grid.set(settings.grid);
    // Out in the open and in space there is no floor for these two.
    for(const part of [this.occlusion,this.grid])updateField(part.root,'hidden',!this.floor);this.tone.set(settings.tone);
  }

  // ---- 동작 ----
  motionPage(h){
    const {document,page}=this,move=changes=>page.setMotion(changes);
    const range=(key,label,min,max,step,format)=>slider(document,{label,min,max,step,format,onInput:value=>move({[key]:value})});
    const flip=(key,label)=>toggle(document,{label,onChange:value=>move({[key]:value})});
    this.states=h('div',{class:'mg-states',role:'group','aria-label':'상태'});
    this.clip=picker(document,{label:'동작',onChange:clip=>page.chooseClip(clip)});
    this.play=toggle(document,{label:'재생',onChange:on=>page.playClip(on)});
    this.rotor=toggle(document,{label:'로터 회전',onChange:on=>move({rpm:on?HOVER_SHARE:0})});
    this.motion={rpm:range('rpm','회전수',0,1,.01,value=>{const top=page.facts?.motion?.rpm;return top?`${formatCount(Math.round(value*top))} rpm`:formatPercent(value);}),
      tilt:range('tilt','틸트',0,90,1,degrees),door:flip('door','문 열기'),boarded:flip('boarded','승객 탑승'),
      ground:flip('ground','바퀴 눌림'),light:flip('light','착륙등'),
      wiper:picker(document,{label:'와이퍼',options:[['auto','자동'],['low','저속'],['high','고속'],['off','끄기']].map(([value,label])=>({value,label})),onChange:wiper=>move({wiper})}),
      taxi:range('taxi','주행 속도',0,8,.1,value=>`${value.toFixed(1)} m/s`),
      turn:range('turn','선회',-30,30,1,value=>value===0?'직진':`${value>0?'우':'좌'} ${Math.abs(Math.round(value))}°/s`),
      stick_roll:range('stick_roll','롤',-20,20,1,degrees),stick_pitch:range('stick_pitch','피치',-20,20,1,degrees),stick_yaw:range('stick_yaw','요',-20,20,1,degrees),
      fault:picker(document,{label:'모터 고장',options:Object.entries(MOTOR_EFFECTS).map(([value,label])=>({value,label})),onChange:fault=>move({fault})}),
      motor:picker(document,{label:'고장 모터',onChange:value=>move({motor:Number(value)})})};
    const m=this.motion;
    return h('div',{class:'mg-page',hidden:''},this.section('states',null,this.states),this.section('clips',null,this.clip.root,this.play.root),
      this.section('parts',null,this.rotor.root,m.rpm.root,m.tilt.root,m.door.root,m.boarded.root),
      this.motionFold=this.fold(m.ground.root,m.light.root,m.wiper.root,m.taxi.root,m.turn.root,m.stick_roll.root,m.stick_pitch.root,m.stick_yaw.root,m.fault.root,m.motor.root),
      this.still=empty(document,'움직이는 부분 없음'));
  }
  // A model has come: what it can do.
  setModel(facts,states){
    this.states.replaceChildren(...states.map(({label,press})=>button(this.document,{label,press})));
    this.fill(this.motion.motor,Array.from({length:facts?.rotors??0},(_,i)=>({id:String(i),name:facts.motors?.[i]??String(i+1)})));
    this.clip.fill((facts?.clips??[]).map((clip,i)=>({value:clip,label:clipName(clip,i)})));
  }
  paintMotion(){
    const {facts,settings,stage}=this.page,motion=facts?.motion??{},m=this.motion,hide=(part,on)=>updateField(part.root,'hidden',on);
    const rotors=facts?.rotors>0,clips=facts?.clips?.length>0;
    hide(this.rotor,!rotors);this.rotor.set(settings.rpm>0);
    const has={rpm:rotors&&settings.rpm>0,tilt:motion.tilt,door:motion.doors,boarded:motion.occupants>0,ground:motion.gear,light:motion.light,wiper:motion.wiper,taxi:motion.wheels,turn:motion.steer,
      stick_roll:motion.surfaces>0,stick_pitch:motion.surfaces>0,stick_yaw:motion.surfaces>0,fault:rotors,motor:rotors&&settings.fault!=='off'};
    for(const [key,on] of Object.entries(has)){hide(m[key],!on);m[key].set(settings[key]);}
    this.shown('states',this.states.children.length>1);this.shown('clips',clips);this.shown('parts',rotors||motion.tilt||motion.doors||motion.occupants>0);
    updateField(this.motionFold,'hidden',!['ground','light','wiper','taxi','turn','stick_roll','fault'].some(key=>has[key]));
    this.moves=Boolean(rotors||clips||Object.values(has).some(Boolean));
    updateField(this.still,'hidden',!facts||this.moves);
    if(clips){this.clip.set(this.page.clip??'');this.play.set(Boolean(stage?.playing));}
  }
  paint(){this.paintPlace();this.paintLight();this.paintMotion();}
  destroy(){this.weather.release();this.side.destroy();}
}
