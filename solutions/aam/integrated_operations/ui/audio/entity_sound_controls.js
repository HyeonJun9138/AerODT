import {soundMuted} from '../../../../../platform/web/shell/sound/cue.js';
import {mapLevels} from '../../../../../platform/web/shell/sound/sound_settings.js';
import {airframeFor} from '../cockpit/cockpit_airframes.js';

// The aircraft a planned flight is drawn with, as an entity of the map; the shape its sound is taken from beside it.
const plannedEntity=(globe,sample)=>({...sample,entity_id:'preview:selected-flight',kind:'uam',flight_phase:sample.stage,
  grounded:sample.airborne===false||sample.kind==='ground',visual_asset_id:typeof globe.flightLayer?.asset==='function'?globe.flightLayer.asset()?.asset_id:globe.flightLayer?.asset?.asset_id});
// Rotors running down after a landing are heard as they are drawn (visualization/web/rotor_run_down.js).
const runningDown=item=>item?.runDown?.shown>1&&!(item.entity?.rotor_radps>0)&&item.lod==='model';
const rigOf=(globe,entity)=>globe.entityScene?.assets?.get?.(entity.visual_asset_id)?.flight_visual??null;

// Use the instrument panel's shaft IDs, never the order of an actuator packet.
// If a recording only has a mean, leave the existing mean-speed model in charge.
function shaftSpeeds(entity){
  const packet=entity.actuator_observation,rotors=packet?.rotors;
  if(!rotors||packet.schema_version!==1||!(entity.rotor_radps>0))return null;
  const craft=airframeFor(entity.visual_asset_id,packet);
  if(!craft)return null;
  const measured=airframeFor(null,packet);
  if(measured&&measured!==craft)return null;
  const speeds=craft.rotors.map(({id})=>(Array.isArray(rotors)?rotors.find(r=>r?.id===id):rotors[id])?.speed_radps);
  return speeds.every(rate=>Number.isFinite(rate)&&rate>=0&&rate<=1000)?speeds:null;
}

// Application-side adaptation of the displayed object; never write back into
// the live entity or display sample buffers.
export function selectedSoundSample(globe){
  if(!globe||globe.entryActive||globe.sceneMode==='2d')return null;
  const item=globe.items?.get(globe.cockpit?.active?globe.cockpit.entityId:(globe.detailId||globe.selected));
  let entity=item?.entity,position=item?.position;
  const manual=item&&globe.entityScene?.manualSample?.(item);
  if(manual?.position){
    // The fleet observation can still say parked/zero RPM during a manual
    // takeover. Listen to the same native sample that drives the visible model.
    entity={...entity,...manual,entity_id:entity.entity_id,kind:'uam',flight_phase:manual.stage,
      grounded:manual.airborne===false,quality:manual.quality,motor_state:manual.motor_state};
    position=globe.C?.Cartesian3?.fromDegrees(manual.position.longitude,manual.position.latitude,manual.position.altitude_m)??position;
  }else if(globe.cockpit?.active&&globe.cockpit.single&&globe.flightLayer?.sample?.position || !globe.cockpit?.active&&globe.flightAnchor&&globe.followedFlightSample){
    const single=globe.cockpit?.active&&globe.cockpit.single;
    const sample=single?globe.flightLayer.sample:globe.followedFlightSample;
    entity=plannedEntity(globe,sample);
    position=single?globe.C.Cartesian3.fromDegrees(sample.position.longitude,sample.position.latitude,sample.position.altitude_m):globe.flightAnchor;
  }else if(entity){
    if(globe.entityScene?.layers?.[entity.kind]?.visible===false)return null;
    const samples=globe.entityScene?.samples,time=samples?.renderTime(entity.entity_id);
    const telemetry=Number.isFinite(time)?samples.telemetryAt(entity.entity_id,time,{}):{};
    entity={...entity};
    for(const key of ['rotor_radps','tilt_deg']){
      // DisplaySamples uses zero for absent channels. Absence is not a
      // measured motor stop, for either simulated or Physical entities.
      if(!Number.isFinite(entity[key]))continue;
      if(Number.isFinite(telemetry[key]))entity[key]=telemetry[key];
    }
    if(telemetry.actuator_observation)entity.actuator_observation=telemetry.actuator_observation;
    if(runningDown(item)){entity.rotor_radps=item.runDown.shown;entity.actuator_observation=null;}
  }
  const camera=globe.viewer?.camera?.positionWC;
  if(!entity||!position||!camera)return null;
  const planned=entity.entity_id==='preview:selected-flight';
  if(entity.kind==='uam'&&entity.actuator_observation){
    const shafts=shaftSpeeds(entity);
    if(shafts)entity={...entity,rotors_rpm:shafts.map(speed=>speed*30/Math.PI)};
  }
  return {entity,rig:rigOf(globe,entity),doorModel:(planned?globe.flightLayer?.model:item?.model)??null,cockpit:Boolean(globe.cockpit?.active),distance:Math.hypot(camera.x-position.x,camera.y-position.y,camera.z-position.z)};
}

// Where the listener is, for the sound of the place (visualization/ambience_mix.js): how high
// above the ground, how far from the nearest deck, what sky is drawn, how much water is about.
// Asked with the ranking, four times a second; a handful of vertiports is no work.
export function placeFacts(globe){
  const camera=globe?.viewer?.camera,p=camera?.positionCartographic,origin=camera?.positionWC;
  if(!p||!origin||!Number.isFinite(p.height))return null;
  let ground=0;
  try{ground=globe.viewer.scene?.globe?.getHeight?.(p)??0;}catch{ground=0;}
  const heightM=p.height-(Number.isFinite(ground)?ground:0);
  const deckDistanceM=heightM<3000?globe.nearestVertiport?.(origin)?.distance??null:null;
  const seen=globe.water?.last,water=seen?.samples>0?Math.min(1,Math.max(0,seen.water/seen.samples)):0;
  const sky=globe.sceneAtmosphere,precipitation=(sky?.shown??sky?.parameters)?.precipitation;
  return {heightM,deckDistanceM,time:globe.soundLook?.time,weather:globe.soundLook?.weather,water,windMps:globe.soundWindMps,precipitation};
}

// Full-fleet ranking is limited to four times a second. Only the six chosen
// neighbours read interpolated telemetry; the render loop is never involved.
const acousticSelections=new WeakMap();
export function sceneSoundSample(globe,now=globalThis.performance.now()){
  if(!globe||globe.entryActive||globe.sceneMode==='2d')return null;
  const camera=globe.viewer?.camera,origin=camera?.positionWC;
  if(!origin||![origin.x,origin.y,origin.z].every(Number.isFinite))return null;
  const selected=selectedSoundSample(globe),selectedId=selected?.entity?.entity_id;
  const cockpit=Boolean(globe.cockpit?.active);
  const spatial=position=>{
    const x=position.x-origin.x,y=position.y-origin.y,z=position.z-origin.z;
    const distance=Math.hypot(x,y,z),right=camera.rightWC;
    return {distance,pan:right&&distance>0?Math.max(-1,Math.min(1,(x*right.x+y*right.y+z*right.z)/distance)):0};
  };
  const visible=item=>item?.position&&['uam','aircraft'].includes(item.entity?.kind)
    &&globe.entityScene?.layers?.[item.entity.kind]?.visible!==false;
  // An aircraft crossing a deck under no rotor thrust is still making a sound,
  // and when it happens it is one of the nearest things to the listener. This
  // is only the ranking pre-filter; whether anything is actually audible is
  // still decided from the profile, so admitting a mover that turns out to be
  // silent costs a place in the shortlist and nothing else. Parked stays
  // excluded: what can be heard is the movement, not the presence.
  // Ground movement only, and the same test the profile uses to decide there is
  // a roll to hear: admitting anything that merely moves would let an airborne
  // aircraft with stopped rotors -- silent either way -- take one of the six
  // places from something that can actually be heard.
  const rolling=e=>{
    if(e.skid_carrier)return false;
    if(!(e.grounded===true||e.airborne===false
      ||['parked','charge','gate_in','gate_out','arrived','complete'].includes(e.flight_phase??e.stage)))return false;
    const velocity=e.velocity_ecef_mps;
    return (Number.isFinite(e.speed_mps)?e.speed_mps
      :Array.isArray(velocity)&&velocity.length===3&&velocity.every(Number.isFinite)?Math.hypot(...velocity):0)>.25;
  };
  const running=e=>!['stale','invalid','unavailable'].includes(e.quality)
    &&!['off','shutdown'].includes(e.motor_state)
    &&(e.kind!=='uam'||rolling(e)||(Number.isFinite(e.rotor_radps)?e.rotor_radps>0:
      e.source!=='physical_uam'&&!e.grounded&&!['parked','charge','gate_in','gate_out','arrived','complete'].includes(e.flight_phase??e.stage)));
  let cache=acousticSelections.get(globe);
  if(!cache||now-cache.time>=250||now<cache.time||cache.selectedId!==selectedId){
    const ranked=[];let aloft=0;
    for(const [id,item] of globe.items??[]){
      if(!visible(item)||!(running(item.entity)||runningDown(item)))continue;
      const {distance}=spatial(item.position);
      // Everything flying within three kilometres is counted for the far chorus of a busy sky;
      // only the nearest six, within two and a half, are given a voice of their own.
      if(Number.isFinite(distance)&&distance<=3000&&!rolling(item.entity))aloft++;
      if(id===selectedId)continue;
      if(!Number.isFinite(distance)||distance>2500)continue;
      // A small retention preference avoids swapping voices at a distance tie.
      ranked.push({id,score:distance*(cache?.ids.includes(id)?.85:1)});
    }
    ranked.sort((a,b)=>a.score-b.score);
    cache={time:now,selectedId,ids:ranked.slice(0,6).map(v=>v.id),aloft,place:placeFacts(globe)};acousticSelections.set(globe,cache);
  }
  const nearby=[];
  for(const id of cache.ids){
    const item=globe.items.get(id);if(!visible(item)||!(running(item.entity)||runningDown(item))||id===selectedId)continue;
    const entity={...item.entity},samples=globe.entityScene?.samples,time=samples?.renderTime(id);
    const telemetry=Number.isFinite(time)?samples.telemetryAt(id,time,{}):{};
    for(const key of ['rotor_radps','tilt_deg'])if(Number.isFinite(entity[key])&&Number.isFinite(telemetry[key]))entity[key]=telemetry[key];
    if(runningDown(item))entity.rotor_radps=item.runDown.shown;
    nearby.push({entity,...spatial(item.position),rig:rigOf(globe,entity)});
  }
  let pan=0;
  const selectedItem=globe.items?.get(selectedId);
  if(!cockpit&&selectedItem?.position)pan=spatial(selectedItem.position).pan;
  const e=selected?.entity,velocity=e?.velocity_ecef_mps;
  const speed=Number.isFinite(e?.speed_mps)?e.speed_mps:Array.isArray(velocity)?Math.hypot(...velocity):0;
  // A close listener hears an outdoor bed; orbit/map overview remains quiet.
  const height=camera.positionCartographic?.height;
  const local=cockpit||(selected?.distance<2500)||(Number.isFinite(height)&&height<2000);
  // The nearest rotor that is turning: close enough, and the birds go quiet.
  let rotorNearM=Infinity;
  if(e&&running(e)&&!rolling(e)&&Number.isFinite(selected.distance))rotorNearM=selected.distance;
  for(const other of nearby)if(!rolling(other.entity)&&other.distance<rotorNearM)rotorNearM=other.distance;
  const inside=cockpit?((globe.cockpit?.camera?.viewpoint??'pilot')==='pilot'?'cockpit':'cabin'):null;
  const place=cache.place&&e?.kind!=='satellite'?{...cache.place,inside,airspeedMps:speed,aloft:cache.aloft??0,rotorNearM}:null;
  const handling=e?.ground_handling,crew=globe.scenarioPassengers?.chargingCrew?.get(selectedId);
  const connector=e?.kind==='uam'&&(handling||crew)?{id:selectedId,inside,pan,distance:selected.distance,
    plugged:handling?handling.phase==='charging':crew.action==='connected'||crew.insert>=.99}:null;
  // The carrier moves independently of the aircraft, even with all rotors stopped.
  const carriers=[];
  for(const [item,unit] of globe.entityScene?.carriers??[]){
    const entity=item.entity,pose=entity?.skid_carrier;
    if(!unit.visible||!pose||pose.phase==='parked'||!visible(item)||['stale','invalid','unavailable'].includes(entity.quality))continue;
    const m=unit.matrix;
    const location=spatial(m?{x:m[12],y:m[13],z:m[14]}:item.position);
    if(!(location.distance<160))continue;
    carriers.push({id:entity.entity_id,pose,time:entity.state_time,own:entity.entity_id===selectedId,inside:cockpit,
      speed:Number.isFinite(entity.speed_mps)?entity.speed_mps:entity.velocity_ecef_mps?Math.hypot(...entity.velocity_ecef_mps):null,...location});
  }
  carriers.sort((a,b)=>Number(b.own)-Number(a.own)||a.distance-b.distance);
  // The aircraft of the planned flight is no part of the fleet: unless it is the one listened to, it is a neighbour.
  const planned=globe.flightLayer,flown=planned?.sample;
  if(flown?.position&&planned.visible!==false&&!flown.manual&&selectedId!=='preview:selected-flight'&&globe.C?.Cartesian3?.fromDegrees){
    const at=spatial(globe.C.Cartesian3.fromDegrees(flown.position.longitude,flown.position.latitude,flown.position.altitude_m));
    const entity=plannedEntity(globe,flown);
    if(at.distance<=2500&&running(entity)){
      nearby.push({entity,...at,rig:rigOf(globe,entity)});
      nearby.sort((a,b)=>a.distance-b.distance);nearby.splice(6);
      if(!rolling(entity)&&at.distance<rotorNearM)rotorNearM=at.distance;
    }
  }
  const viewGain=globe.viewSoundGain?.(now)??1;
  return {...selected,cockpit,pan,nearby,...(connector?{connector}:{}),...(viewGain<1?{viewGain}:{}),...(carriers.length?{carriers}:{}),
    environment:local&&e?.kind!=='satellite'?{speed:Math.min(1,Math.max(0,speed/80))}:null,place};
}

export class EntitySoundControls {
  // settings: the page's one set of sound settings (shell/sound/sound_settings.js). With it the levels and the on
  // and off are that set's, the sliders here show it, and nothing is kept under the map's own keys.
  constructor({document=globalThis.document,audio,readSample,storage,settings=null}={}){
    Object.assign(this,{document,audio,readSample,settings});this.timer=null;this.destroyed=false;this.resting=false;
    if(settings)this.applyLevels();
    else try{this.storage=storage??globalThis.localStorage;const saved=this.storage?.getItem('aerodt.sound.volume.v1');
      if(saved!==null&&saved!==undefined&&saved!=='')audio.setVolume(Number(saved));}catch{}
    this.button=document.getElementById('sound-toggle');this.slider=document.getElementById('sound-volume');
    this.output=document.getElementById('sound-volume-value');this.status=document.getElementById('sound-status');
    this.preferred=true;
    if(settings)this.preferred=settings.value.enabled;
    else try{this.preferred=this.storage?.getItem('aerodt.sound.enabled.v1')!=='false';}catch{}
    this.activate=async()=>{
      if(!this.preferred||audio.volume===0||this.destroyed||this.document.hidden)return false;
      // A resting map's context sleeps on purpose; a key or pointer does not wake it,
      // only a sound that is actually played does (SelectedEntityAudio.playEffect).
      if(audio.enabled&&(this.resting||audio.context?.state==='running'))return true;
      if(this.activation)return this.activation;
      this.activation=audio.enable().then(enabled=>{
        if(!this.preferred||this.destroyed){audio.disable();return false;}
        this.error=enabled?'':'소리 시작 대기';this.sync();return enabled;
      }).finally(()=>{this.activation=null;});
      return this.activation;
    };
    const soundToggle=target=>target?.closest?.('#sound-toggle,[data-settings-source-id="sound-toggle"]');
    // Some browsers emit a click even after a camera drag returns to its starting pixel. Remember the excursion;
    // device startup belongs to an intentional tap or activation key and can block for a whole video frame.
    this.press=event=>{
      if(event.isPrimary===false){this.dragged=true;return;}
      this.pointerStart={id:event.pointerId,x:event.clientX,y:event.clientY};this.dragged=event.button!==0;
    };
    this.move=event=>{
      const start=this.pointerStart;
      if(start&&event.pointerId===start.id&&(Math.abs(event.clientX-start.x)>3||Math.abs(event.clientY-start.y)>3))this.dragged=true;
    };
    this.release=event=>{
      this.move(event);
      if(event.pointerId===this.pointerStart?.id)this.pointerStart=null;
    };
    this.cancelPress=()=>{this.pointerStart=null;this.dragged=true;};
    this.unlock=event=>{
      if(event.isTrusted&&!event.repeat&&(event.key==='Enter'||event.key===' ')&&!this.resting&&!soundToggle(event.target))void this.activate();
    };
    this.clickSound=event=>{
      if(!event.isTrusted||soundToggle(event.target)||!this.preferred)return;
      if(event.button>0||((event.detail>0||event.pointerType)&&this.dragged))return;
      const button=event.target?.closest?.('button,[role="button"],summary,a[href]');
      if(button?(button.disabled||button.getAttribute('aria-disabled')==='true'):this.resting)return;
      // The press is what lets the scene's sound start. What the press itself sounds like, and every
      // other interface sound, is shell/sound's for all domains (2026-12-09 sound plan).
      void this.activate();
    };
    document.addEventListener('pointerdown',this.press,true);document.addEventListener('pointermove',this.move,true);
    document.addEventListener('pointerup',this.release,true);document.addEventListener('pointercancel',this.cancelPress,true);
    document.addEventListener('keydown',this.unlock,true);
    // A warning of the interface (shell/sound) is heard over the scene.
    this.duck=event=>{audio.duck?.(event.detail?.db,event.detail?.seconds);};
    document.addEventListener('click',this.clickSound,true);document.addEventListener('aerodt:sound-duck',this.duck);
    this.button.onclick=async()=>{
      if(this.destroyed)return;
      // One set: the switch is changed there, and this hears of it like everyone else (followSettings).
      if(this.settings){this.settings.set({enabled:!this.settings.value.enabled});return;}
      this.preferred=!this.preferred;
      try{this.storage?.setItem('aerodt.sound.enabled.v1',String(this.preferred));}catch{}
      // The whole-sound switch: the interface sounds follow it wherever the viewer goes next.
      soundMuted('all',!this.preferred,this.document);
      if(!this.preferred){audio.disable();this.error='';this.sync();return;}
      await this.activate();this.sync();
    };
    if(this.slider)this.slider.value=String(Math.round(audio.volume*100));
    // Settings windows forward a synthetic input to the source slider. Capture the operator's trusted edit
    // on the visible slider and unlock after that same event has forwarded the positive volume.
    this.mirroredVolume=event=>{
      if(event.isTrusted&&event.target?.dataset?.settingsSourceId==='sound-volume'&&audio.volume===0&&
          Number(event.target.value)>0&&this.preferred&&!audio.enabled)queueMicrotask(this.activate);
    };
    document.addEventListener('input',this.mirroredVolume,true);
    if(this.slider)this.slider.oninput=event=>{
      if(this.settings){this.settings.set({master:Number(this.slider.value)/100});return;}
      const wasSilent=audio.volume===0;
      audio.setVolume(Number(this.slider.value)/100);
      if(event?.isTrusted&&wasSilent&&audio.volume>0&&this.preferred&&!audio.enabled)void this.activate();
      try{this.storage?.setItem('aerodt.sound.volume.v1',String(audio.volume));}catch{}
      this.paint();
    };
    this.mixSliders=[];
    // With one set the other rows are its figures, by their own names there.
    this.setRows=[];
    for(const [id,key] of settings?[['sound-aircraft','aircraft'],['sound-traffic','traffic'],['sound-environment','ambient']]:[]){
      const slider=document.getElementById(id),output=document.getElementById(id+'-value');
      if(!slider)continue;
      slider.oninput=()=>settings.set({[key]:Number(slider.value)/100});
      this.mixSliders.push(slider);this.setRows.push({slider,output,key});
    }
    if(settings)this.stopWatching=settings.watch((value,changed)=>this.followSettings(changed));
    for(const channel of settings?[]:['traffic','environment']){
      const slider=document.getElementById('sound-'+channel),output=document.getElementById('sound-'+channel+'-value');
      if(!slider)continue;
      const key='aerodt.sound.'+channel+'.v1';
      try{const saved=this.storage?.getItem(key);if(saved!==null&&saved!==undefined&&saved!=='')audio.setMix(channel,Number(saved));}catch{}
      const paint=()=>{slider.value=String(Math.round(audio[channel+'Volume']*100));if(output)output.textContent=slider.value+'%';};
      slider.oninput=()=>{audio.setMix(channel,Number(slider.value)/100);try{this.storage?.setItem(key,String(audio[channel+'Volume']));}catch{}paint();};
      this.mixSliders.push(slider);paint();
    }
    this.visibility=async()=>{await audio.setHidden(document.hidden);if(!this.destroyed)this.sync();};
    document.addEventListener('visibilitychange',this.visibility);
    audio.hidden=Boolean(document.hidden);this.paint();
  }
  // The one set's figures as this engine takes them (the map was made around its own defaults).
  applyLevels(){
    const levels=mapLevels(this.settings.value);
    this.audio.setVolume(levels.volume);
    for(const channel of ['traffic','environment','aircraft'])this.audio.setMix(channel,levels[channel]);
  }
  // The set changed, here or anywhere else. Switching on inside a press is still that press, so sound may start.
  followSettings(changed=[]){
    if(this.destroyed)return;
    const wasSilent=this.audio.volume===0;
    this.applyLevels();
    if(changed.includes('enabled')){
      this.preferred=this.settings.value.enabled;
      if(!this.preferred){this.audio.disable();this.error='';this.sync();return;}
      void Promise.resolve(this.activate()).then(()=>{if(!this.destroyed)this.sync();});
    }else if(wasSilent&&this.audio.volume>0&&this.preferred&&!this.audio.enabled)void this.activate();
    this.paint();
  }
  paint(){
    const label=this.preferred?'소리 끄기':'소리 켜기';
    if(this.button.getAttribute?.('aria-pressed')!==String(this.preferred))this.button.setAttribute('aria-pressed',String(this.preferred));
    if(this.button.getAttribute?.('aria-label')!==label)this.button.setAttribute('aria-label',label);
    if(this.button.title!==label)this.button.title=label;
    if(this.settings){
      const set=this.settings.value,show=(slider,output,value)=>{
        const percent=String(Math.round(value*100));
        if(this.document.activeElement!==slider&&slider.value!==percent)slider.value=percent;
        if(output&&output.textContent!==percent+'%')output.textContent=percent+'%';
      };
      if(this.slider)show(this.slider,this.output,set.master);
      for(const {slider,output,key} of this.setRows)show(slider,output,set[key]);
    }else if(this.output)this.output.textContent=`${Math.round(this.audio.volume*100)}%`;
    const sample=this.sample,nearby=sample?.nearby?.length??0;
    // The state in a few words; what it means and what to do is said on hover.
    const [state,detail]=this.error?[this.error,'화면을 클릭하면 다시 시도']:
      !this.preferred?['음소거','소리 버튼으로 켜기']:
      !this.audio.enabled?['소리 켜짐, 시작 대기','클릭하거나 Enter 또는 Space 키를 누르면 시작']:
      this.document.hidden?['백그라운드 음소거','']:
      !sample?['재생 대기','3D 시점에서 환경과 기체 소리 재생']:
      !sample.entity?[`환경음, 주변 기체 ${nearby}대`,'거리와 방향 반영']:
      sample.entity.kind==='satellite'?['위성 연출음','실제 우주 소리 아님']:
      sample.entity.kind==='uam'?(Number.isFinite(sample.entity.rotor_radps)?[`RPM 연동, 주변 기체 ${nearby}대`,'환경음, 합성음']:
        sample.entity.source==='physical_uam'?['RPM 관측 없음, 모터음 대기','']:['대표 합성음, RPM 미측정','비행 단계 기반 대표 합성음']):
      ['항공기 대표 합성음','실제 엔진 상태와 다를 수 있음'];
    if(!this.status)return;
    if(this.status.textContent!==state)this.status.textContent=state;
    if(this.status.title!==detail)this.status.title=detail;
  }
  tick(){
    try{this.sample=this.readSample();this.audio.update(this.sample);}catch{this.sample=null;this.audio.update(null);}
    if(!this.audio.enabled){clearInterval(this.timer);this.timer=null;}
    this.paint();
  }
  sync(){
    clearInterval(this.timer);this.timer=null;
    if(this.audio.enabled&&!this.document.hidden&&!this.resting){this.tick();if(this.audio.enabled)this.timer=setInterval(()=>this.tick(),50);}
    this.paint();
  }
  // The map this sound belongs to is covered (the home screen, a studio) and resting: the
  // scene goes quiet, is not sampled, and its audio context sleeps until the map comes
  // back. Interface clicks still sound; each wakes the context only for its own length.
  setResting(resting){
    resting=Boolean(resting);if(resting===this.resting||this.destroyed)return;
    this.resting=resting;
    if(resting){this.sample=null;try{this.audio.update(null);}catch{}}
    try{this.audio.setResting?.(resting);}catch{}
    this.sync();
  }
  async destroy(){
    this.destroyed=true;clearInterval(this.timer);this.timer=null;
    this.document.removeEventListener('pointerdown',this.press,true);this.document.removeEventListener('pointermove',this.move,true);
    this.document.removeEventListener('pointerup',this.release,true);this.document.removeEventListener('pointercancel',this.cancelPress,true);
    this.document.removeEventListener('keydown',this.unlock,true);
    this.document.removeEventListener('click',this.clickSound,true);this.document.removeEventListener('aerodt:sound-duck',this.duck);
    this.document.removeEventListener('visibilitychange',this.visibility);this.button.onclick=null;if(this.slider)this.slider.oninput=null;
    this.document.removeEventListener('input',this.mirroredVolume,true);this.stopWatching?.();
    for(const slider of this.mixSliders)slider.oninput=null;
    await this.audio.destroy();
  }
}
