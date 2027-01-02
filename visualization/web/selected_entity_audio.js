import {entitySoundProfile} from './entity_sound_profile.js';
import {aircraftFrame,aircraftVoice,soundMemory} from './aircraft_voice.js';
import {DroneSoundEngine,propellerWave} from './drone_sound_engine.js';
import {sceneAmbience} from './ambience_mix.js';
import {AmbiencePlayer} from './ambience_player.js';
import {renderCue} from './sound_cues.js';
import {CarrierAudio} from './skid_carrier_audio.js';
import {doorShare} from './cabin_passengers.js';
import {doorListener} from './door_motion.js';

// The audio clock owns smoothing. No per-frame buffer generation, file loads,
// runtime commands or simulated-time acceleration of oscillator pitch.
const scheduledTargets=new WeakMap();
// Rotors are no longer the only thing an aircraft can be heard doing: one with
// its rotors stopped still rolls across a deck, and one in the air still drives
// its nacelles over. A voice is wanted if any of the three is happening.
const audible=profile=>profile.level>0||profile.roll>0||profile.servo>0;
// A resting map (home or a studio covers it) has nothing audible, so the context
// sleeps once the last sound has faded instead of rendering a silent graph.
const REST_SLEEP_MS=1500;
// How many aircraft's tilt histories are kept. One is selected and six are
// traffic, so this is already generous; it exists so a fleet flying past over
// an afternoon cannot turn the measurement into a register of everything ever
// heard.
const MOTION_MEMORY=24;
// The recorded beds and the one-off aircraft sounds are made at the level they are meant to be
// heard at; the master at its default volume sits about ten decibels under that, so they are
// lifted by as much and then follow the volume like everything else.
const PLACE_OUTPUT=3.3,EVENT_OUTPUT=3.3;
// The air taxi being listened to is played by the flight room's own engine. That room's overall level is .8 where this
// map's is .45 (platform/web/shell/sound/sound_settings.js), so the two are equally loud at every setting of the viewer.
const ROOM_MASTER=.8/.45;
// The cheap voice of a neighbour, at the level of that engine's output for the same aircraft (measured by
// rendering both, tools/web_visualization/map_voice_check.mjs).
const NEIGHBOUR_TONE=.6,NEIGHBOUR_AIR=1.35;
// Letting go of one aircraft and taking up another: the first fades before the voices are the second's.
const SWAP_S=.22;
// Out here nothing of an air taxi is left (entity_sound_profile.js has the same edge).
const HEARD_M=12600;
const SPEED_OF_SOUND_MPS=343;
// A touchdown or a lift-off is heard for aircraft this near, and not twice within this long.
const EVENT_RANGE_M=300,EVENT_REST_S=4;
const DECK=new Set(['parked','charge','gate_in','gate_out','arrived','complete']);
// A person on a deck is heard walking: a step for every 0.7 m, a longer stride when running.
const STRIDE_M=.7,RUN_STRIDE_M=1.1,RUN_MPS=2.2,STEP_FILES=6;
// A cabin door is heard from the seats and from this near on the deck.
const DOOR_RANGE_M=40;
// How much of the aircraft is heard when the day is run faster than it happens (2026-12-09 plan,
// 4.4): half at four times, about a third at eight and over, nothing while it is paused. The
// place goes on at its own pace whatever the clock does: a paused day is a stopped world, not a
// stopped film.
const paceShare=pace=>pace<=0?0:pace>=8?.355:pace>=4?.5:1;
const between=(value,low,high)=>Math.max(low,Math.min(high,value));
function target(param,value,time,tau=.28){
  const previous=scheduledTargets.get(param);
  if(previous?.value===value&&previous.tau===tau)return;
  scheduledTargets.set(param,{value,tau});
  param.cancelAndHoldAtTime?.(time);
  // Preserve the running envelope: cancelling a target can jump back to its
  // previous event value. Web Audio computes continuity when retargeted.
  param.setTargetAtTime(value,time,tau);
}
function makeVoice(context,destination,noise,wave,offset=0) {
  const nodes=[],sources=[];
  const make=method=>{const node=context[method]();nodes.push(node);return node;};
  const output=make('createGain');output.gain.value=0;
  const panner=make('createStereoPanner');output.connect(panner);panner.connect(destination);
  const lowpass=make('createBiquadFilter');lowpass.type='lowpass';lowpass.Q.value=.55;lowpass.frequency.value=1600;lowpass.connect(output);
  // The rotors' tones pass a filter of their own that opens as they work harder; wide open for everything else.
  const work=make('createBiquadFilter');work.type='lowpass';work.Q.value=.6;work.frequency.value=9000;work.connect(lowpass);
  const rotor=make('createGain');rotor.gain.value=0;rotor.connect(work);
  const tones=[];
  for(const detune of [-2.5,2.5]){
    const osc=make('createOscillator');osc.setPeriodicWave(wave);osc.detune.value=detune;osc.frequency.value=100;
    // Unequal layers avoid the deep periodic cancellation of two equally
    // loud, slightly detuned rotors (heard as an artificial on/off pulse).
    const layer=make('createGain');layer.gain.value=tones.length?.32:1;
    osc.connect(layer);layer.connect(rotor);sources.push(osc);tones.push(osc);
  }
  const motor=make('createOscillator');motor.type='sine';motor.frequency.value=500;
  const motorGain=make('createGain');motorGain.gain.value=0;motor.connect(motorGain);motorGain.connect(lowpass);sources.push(motor);
  const air=make('createBufferSource');air.buffer=noise;air.loop=true;
  const airFilter=make('createBiquadFilter');airFilter.type='bandpass';airFilter.frequency.value=650;airFilter.Q.value=.6;
  const airGain=make('createGain');airGain.gain.value=0;air.connect(airFilter);airFilter.connect(airGain);airGain.connect(lowpass);sources.push(air);
  const flutter=make('createOscillator');flutter.type='sine';flutter.frequency.value=12;
  const flutterDepth=make('createGain');flutterDepth.gain.value=0;flutter.connect(flutterDepth);flutterDepth.connect(rotor.gain);sources.push(flutter);
  // Wheels on a deck: low and broadband, nothing tonal in it. It takes a second
  // tap off the noise already running rather than starting another source --
  // eight voices are built, and looping buffer sources are the expensive part.
  const rollFilter=make('createBiquadFilter');rollFilter.type='lowpass';rollFilter.frequency.value=170;rollFilter.Q.value=.9;
  const rollGain=make('createGain');rollGain.gain.value=0;
  air.connect(rollFilter);rollFilter.connect(rollGain);rollGain.connect(lowpass);
  // The tilt actuators: a narrow band that exists only while something is being
  // driven. A tone for the drive and a little of the same noise through the same
  // narrow filter for the grain of the mechanism, so it reads as machinery
  // rather than as a sine being faded up.
  const servo=make('createOscillator');servo.type='sawtooth';servo.frequency.value=180;
  const servoFilter=make('createBiquadFilter');servoFilter.type='bandpass';servoFilter.frequency.value=900;servoFilter.Q.value=3.2;
  const servoGrain=make('createGain');servoGrain.gain.value=.45;
  const servoGain=make('createGain');servoGain.gain.value=0;
  servo.connect(servoFilter);air.connect(servoGrain);servoGrain.connect(servoFilter);
  servoFilter.connect(servoGain);servoGain.connect(lowpass);sources.push(servo);
  for(const source of sources){if(source===air)source.start(0,offset);else source.start();}
  return {output,panner,lowpass,work,wave,rotor,tones,motor,motorGain,airFilter,airGain,flutter,flutterDepth,
    rollFilter,rollGain,servo,servoFilter,servoGain,nodes,sources};
}

const SILENT_FRAME={airframe:{roll_level:0,roll_hz:100,whoosh_level:0,whoosh_hz:600},path:{gain:0,lowpass_hz:8000,delay_s:0,pan:0},events:[],brightness:1};
// A slow irregular wander between -1 and 1 for the gusts. A sine here is heard as the wind
// breathing in time; this is noise held below a few hertz (as drone_sound_engine.js has it).
function wanderBuffer(context,seconds=9){
  const rate=context.sampleRate,length=Math.floor(seconds*rate),buffer=context.createBuffer(1,length,rate);
  const data=buffer.getChannelData(0),smooth=1-Math.exp(-2*Math.PI*5/rate);
  let seed=0x51f3a9,a=0,b=0,peak=1e-9;
  for(let pass=0;pass<2;pass++)for(let i=0;i<length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    a+=(seed/2147483648-1-a)*smooth;b+=(a-b)*smooth;
    if(pass){data[i]=b;peak=Math.max(peak,Math.abs(b));}
  }
  for(let i=0;i<length;i++)data[i]/=peak;
  return buffer;
}
function makeAmbient(context,destination,noise){
  const output=context.createGain();output.gain.value=0;output.connect(destination);
  const lowpass=context.createBiquadFilter();lowpass.type='lowpass';lowpass.Q.value=.5;lowpass.connect(output);
  const airFilter=context.createBiquadFilter();airFilter.type='bandpass';airFilter.Q.value=.45;airFilter.connect(lowpass);
  const airGain=context.createGain();airGain.gain.value=0;airGain.connect(airFilter);
  const air=context.createBufferSource();air.buffer=noise;air.loop=true;air.connect(airGain);air.start(0,8.3);
  const gust=context.createBufferSource();gust.buffer=wanderBuffer(context);gust.loop=true;if(gust.playbackRate)gust.playbackRate.value=.3;
  const depth=context.createGain();depth.gain.value=.045;gust.connect(depth);depth.connect(airGain.gain);gust.start(0,2.3);
  return {output,lowpass,airGain,airFilter,depth,sources:[air,gust],nodes:[output,lowpass,airFilter,airGain,air,gust,depth]};
}

export class SelectedEntityAudio {
  // `createPlace` makes what plays the recorded beds and birds of the place (ambience_player.js).
  constructor({createContext=()=>new (globalThis.AudioContext??globalThis.webkitAudioContext)(),
    createPlace=(context,destination)=>new AmbiencePlayer(context,destination)}={}){
    this.createContext=createContext;this.createPlace=createPlace;this.heard=new Map();this.cueBuffers=new Map();this.enabled=false;this.hidden=false;this.volume=.45;this.voices=[];this.active=0;this.key=null;this.version=0;this.traffic=[];this.trafficVolume=.65;this.environmentVolume=.45;this.aircraftVolume=1;
    this.motion=new Map();this.resting=false;this.restTimer=null;
  }
  // A tilt angle says where the nacelles are; only its rate says whether
  // anything is driving them, and that takes two observations. Smoothed,
  // because updates are 50 ms apart and the angle arrives rounded: the raw
  // difference quantises into steps of several degrees a second, and an
  // actuator built straight on it chatters instead of running.
  tiltRate(entity){
    const id=entity?.entity_id,now=this.context.currentTime;
    if(!id||!Number.isFinite(entity.tilt_deg))return 0;
    const seen=this.motion.get(id),gap=seen?now-seen.at:0;
    if(seen&&gap<=1e-3)return seen.rate;    // same audio frame: nothing new to measure
    // A gap long enough for the aircraft to have done anything in between says
    // nothing about a servo, so the measurement starts again rather than
    // reporting the whole change as one sweep.
    const rate=!seen||gap>1.5?0:seen.rate+((entity.tilt_deg-seen.tilt)/gap-seen.rate)*.35;
    // Deleted before it is set, so insertion order is recency order and the
    // eviction below takes the least recently heard rather than whichever
    // aircraft happened to be heard first and has been flying ever since.
    this.motion.delete(id);this.motion.set(id,{tilt:entity.tilt_deg,at:now,rate});
    if(this.motion.size>MOTION_MEMORY){
      for(const [key,value] of this.motion)if(now-value.at>5)this.motion.delete(key);
      const excess=this.motion.size-MOTION_MEMORY;
      if(excess>0)for(const key of [...this.motion.keys()].slice(0,excess))this.motion.delete(key);
    }
    return rate;
  }
  profileFor(sample){
    return entitySoundProfile(sample?.entity,sample?.distance,{tiltRate:this.tiltRate(sample?.entity),rig:sample?.rig});
  }
  build(){
    const c=this.context=this.createContext();
    this.master=c.createGain();this.master.gain.value=0;
    this.limiter=c.createDynamicsCompressor();
    for(const [key,value] of Object.entries({threshold:-12,knee:6,ratio:8,attack:.005,release:.2}))this.limiter[key].value=value;
    // Everything of the scene passes one gain that steps back for a moment when the interface
    // has a warning to give (duck()).
    this.duckGain=c.createGain();this.duckGain.gain.value=1;
    this.master.connect(this.duckGain);this.duckGain.connect(this.limiter);
    // Past the limiter nothing may square off when a deck full of aircraft is heard at once: a
    // soft curve takes what is left (unchanged where it is quiet).
    this.ceiling=typeof c.createWaveShaper==='function'?c.createWaveShaper():null;
    if(this.ceiling){
      this.ceiling.curve=Float32Array.from({length:1025},(_,i)=>.98*Math.tanh((i/512-1)/.98));
      this.limiter.connect(this.ceiling);this.ceiling.connect(c.destination);
    }else this.limiter.connect(c.destination);
    // What the flight room's engine plays has its own limiter behind it: it joins after this one.
    this.roomOut=c.createGain();this.roomOut.gain.value=0;this.roomDuck=c.createGain();this.roomDuck.gain.value=1;
    this.roomOut.connect(this.roomDuck);this.roomDuck.connect(this.ceiling??c.destination);
    this.wave=c.createPeriodicWave(new Float32Array(7),new Float32Array([0,1,.3,.14,.07,.035,.015]));
    this.effects=Array.from({length:4},()=>{
      const tone=c.createOscillator(),gain=c.createGain();tone.type='sine';gain.gain.value=0;
      tone.connect(gain);gain.connect(this.master);tone.start();return {tone,gain,sources:[tone],nodes:[tone,gain]};
    });this.effectIndex=0;this.effectTimes=new Map();
    this.ready=true;
  }
  sceneNoise(){
    if(this.noise)return this.noise;
    const c=this.context,length=Math.ceil(c.sampleRate*11),buffer=c.createBuffer(1,length,c.sampleRate);
    const data=buffer.getChannelData(0);
    // Warm the colour filter with exactly one period before writing its looped output.
    let seed=0x4ae0d7,low=0;
    for(let i=0;i<length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=seed/2147483648-1;
      low=.88*low+.12*data[i];
    }
    for(let i=0;i<length;i++){low=.88*low+.12*data[i];data[i]=low*2;}
    this.noise=buffer;return buffer;
  }
  releaseFailedGraph(){
    this.carrierAudio?.close();this.carrierAudio=null;
    this.place?.close?.();
    const context=this.context;
    this.version++;this.enabled=false;this.ready=false;this.context=null;this.key=null;
    this.roomOut=this.roomDuck=this.engine=this.engineKey=this.engineSwap=null;this.waves=null;
    this.master=this.limiter=this.ceiling=this.noise=this.wave=this.ambient=this.effects=this.place=this.placeBus=null;
    this.voices=[];this.traffic=[];this.heard.clear();this.cueBuffers.clear();
    return context?.close().catch(()=>{});
  }
  async enable(){
    if(this.disposed)return false;
    const version=++this.version;clearTimeout(this.suspendTimer);
    try{
      if(!this.context)this.build();
      if(!this.hidden)await this.context.resume();
      if(version!==this.version||this.disposed)return false;
      if(this.hidden)await this.context.suspend();
      this.enabled=true;this.applyVolume();if(this.resting)this.sleepAfter(REST_SLEEP_MS);return true;
    }catch{
      this.enabled=false;
      if(!this.ready)await this.releaseFailedGraph();
      return false;
    }
  }
  applyVolume(){
    if(!this.master)return;
    if(!this.enabled||!this.volume||this.hidden)this.place?.quietWeather?.();
    // The engine and the rest of the scene have separate output paths. Shape
    // both without changing saved levels or the independent warning duck.
    const view=this.enabled&&!this.hidden?(this.viewGain??1):0;
    const tau=view<1?.055:.16;
    target(this.master.gain,this.volume**1.3*.85*view,this.context.currentTime,tau);
    target(this.roomOut.gain,this.volume>0?view:0,this.context.currentTime,tau);
  }
  setVolume(value){if(Number.isFinite(value)){this.volume=Math.max(0,Math.min(1,value));this.applyVolume();}}
  setMix(channel,value){
    if(['traffic','environment','aircraft'].includes(channel)&&Number.isFinite(value))this[channel+'Volume']=Math.max(0,Math.min(1,value));
    if(!this.environmentVolume)this.place?.quietWeather?.();
  }
  disable(){
    this.carrierAudio?.update([]);
    this.version++;this.enabled=false;this.applyVolume();clearTimeout(this.suspendTimer);
    this.suspendTimer=setTimeout(()=>{if(!this.enabled&&!this.disposed)void this.context?.suspend().catch(()=>{});},800);
  }
  async setHidden(hidden){
    if(hidden)this.carrierAudio?.update([]);
    this.hidden=Boolean(hidden);this.applyVolume();
    if(!this.context||this.disposed)return;
    if(hidden){for(const gain of [this.master.gain,this.roomOut.gain]){gain.cancelScheduledValues(this.context.currentTime);gain.setValueAtTime(0,this.context.currentTime);scheduledTargets.delete(gain);}await this.context.suspend().catch(()=>{});}
    else if(this.enabled&&!this.resting){try{await this.context.resume();this.applyVolume();}catch{this.disable();}}
  }
  // The map is covered and resting: the scene has already been told to go quiet, and
  // once that has faded the context is suspended. An interface effect wakes it for
  // its own length (playEffect); uncovering the map wakes it for good.
  setResting(resting){
    this.resting=Boolean(resting);clearTimeout(this.restTimer);this.restTimer=null;
    if(this.resting)this.place?.quietWeather?.();
    if(!this.context||this.disposed)return;
    if(this.resting)this.sleepAfter(REST_SLEEP_MS);
    else if(this.enabled&&!this.hidden&&this.context.state==='suspended')void this.context.resume().then(()=>this.applyVolume()).catch(()=>{});
  }
  sleepAfter(ms){
    clearTimeout(this.restTimer);
    this.restTimer=setTimeout(()=>{this.restTimer=null;if(this.resting&&!this.disposed)void this.context?.suspend().catch(()=>{});},ms);
  }
  update(sample){
    if(!this.enabled||this.hidden||this.disposed||!this.context)return;
    // A failed allocation may have already connected nodes. Closing this context also releases those nodes.
    try{this.mixScene(sample);}catch{void this.releaseFailedGraph();}
  }
  mixScene(sample){
    const view=Number.isFinite(sample?.viewGain)?between(sample.viewGain,0,1):1;
    if(view!==(this.viewGain??1)){this.viewGain=view;this.applyVolume();}
    const c=this.context,profile=this.profileFor(sample),key=sample?.entity?.entity_id??null;
    const pace=Number.isFinite(sample?.timeScale)?sample.timeScale:1,heard=paceShare(pace);
    const equipment=heard>0&&this.volume>0?(sample?.carriers??[]).map(s=>({...s,
      level:heard*(s.own?this.aircraftVolume:pace>=8?0:this.trafficVolume)})).filter(s=>s.level>0):[];
    if(equipment.length)this.carrierAudio??=new CarrierAudio(c,this.master);
    this.carrierAudio?.update(equipment);
    if(key!==this.key){
      if(this.voices.length)target(this.voices[this.active].output.gain,0,c.currentTime,.23);
      this.active=1-this.active;this.key=key;
    }
    const room=this.hearRoom(sample,profile,heard,pace);
    if(room||!key||!audible(profile)||this.volume===0||heard===0||this.aircraftVolume===0){
      // Rotors run down, they do not switch off: the same aircraft gone quiet fades over about
      // three seconds with its pitch falling. Letting go of an aircraft, or of the volume, is quick,
      // and a paused day falls silent in a third of a second.
      const runDown=Boolean(key)&&this.volume>0&&heard>0&&this.aircraftVolume>0;
      for(const voice of this.voices){
        target(voice.output.gain,0,c.currentTime,heard===0?.1:runDown?1:.25);
        if(runDown)for(const tone of voice.tones)target(tone.frequency,25,c.currentTime,1.2);
        voice.presence=0;
      }
    }
    else {
      if(!this.voices.length){
        const noise=this.sceneNoise();
        this.voices=[makeVoice(c,this.master,noise,this.wave),makeVoice(c,this.master,noise,this.wave,1.7)];
      }
      this.updateVoice(this.voices[this.active],sample,profile,(sample.cockpit?1.25:1)*heard*this.aircraftVolume,true);
    }
    // At eight times and over only the aircraft being listened to is left.
    this.updateTraffic(pace>=8||heard===0?{...sample,nearby:[]}:sample,pace>=4?.5:1);
    this.hearEvents(sample);
    // The place: where the listener is decides what is heard of the city, the deck, the birds.
    const place=sample?.place?sceneAmbience(sample.place):null;
    if(place&&this.volume>0&&this.environmentVolume>0){
      if(!this.place){
        this.placeBus=c.createGain();this.placeBus.gain.value=0;this.placeBus.connect(this.master);
        this.place=this.createPlace(c,this.placeBus);
      }
      target(this.placeBus.gain,PLACE_OUTPUT*this.environmentVolume/.45,c.currentTime,.3);
      if(sample.connector&&pace>0&&pace<=2)place.connector=sample.connector;
      this.place.update(place,c.currentTime);
      this.hearSteps(sample);
      this.hearDoor(sample);
    }else if(this.place){
      this.place.update(null,c.currentTime);
      target(this.placeBus.gain,0,c.currentTime,.3);
    }
    const env=sample?.environment;
    const wind=Math.max(0,Math.min(1,env?.speed??0)),cockpit=Boolean(sample?.cockpit);
    // Outside, the wind is the place's own: how high the listener is and how hard it blows. In
    // the cabin what is heard is the stream of the flight, as it always was.
    const outside=place&&!cockpit?place.wind:null;
    const ambientLevel=outside ? this.environmentVolume/.45*(.02+.12*Math.min(1.2,outside.level))
      // (Seated in an aircraft whose engine makes its own stream, only the rest of the cabin is left of it.)
      : env ? this.environmentVolume/.45* (cockpit?(room?.stream?.level>0?.2:.55):1)*(.035+.10*wind) : 0;
    if(!this.ambient){
      if(!ambientLevel||!this.volume)return;
      this.ambient=makeAmbient(c,this.master,this.sceneNoise());
    }
    target(this.ambient.output.gain,ambientLevel,c.currentTime,env||outside?1.2:.25);
    target(this.ambient.airGain.gain,.45,c.currentTime,.7);
    target(this.ambient.airFilter.frequency,outside?outside.hz:180+wind*550,c.currentTime,.8);
    target(this.ambient.depth.gain,.45*(outside?outside.gust:.1),c.currentTime,.8);
    target(this.ambient.lowpass.frequency,cockpit?850:2400,c.currentTime,.7);
  }
  // A warning is heard over the scene: all of it steps back by so many decibels, and returns.
  duck(db=-6,seconds=.8){
    if(!this.duckGain||!this.context||this.disposed||!Number.isFinite(db)||!Number.isFinite(seconds))return false;
    const now=this.context.currentTime;
    for(const {gain} of [this.duckGain,this.roomDuck]){
      gain.cancelScheduledValues?.(now);
      gain.setTargetAtTime(10**(Math.max(-24,Math.min(0,db))/20),now,.04);
      gain.setTargetAtTime(1,now+Math.max(.1,seconds),.15);
    }
    return true;
  }
  // The air taxi being listened to, by the engine of the flight room: the same note, blades and air for the same rotor
  // speed on both screens. Null where that engine does not play (nothing of this kind selected, a device that cannot
  // build it): the cheap voice is then the aircraft's, as it is the neighbours'.
  hearRoom(sample,profile,heard,pace){
    const c=this.context,entity=sample?.entity,now=c.currentTime;
    const wanted=entity?.kind==='uam'&&Number.isFinite(sample.distance)&&typeof c.createDelay==='function'&&typeof c.createWaveShaper==='function'
      ?entity.entity_id:null;
    if(!wanted&&(!this.engine||!this.engineKey))return null; // nothing to play and nothing still fading
    if(!this.engine){
      // Quiet things (a parked aircraft) are no reason to build it.
      if(!audible(profile)||this.volume===0||heard===0||this.aircraftVolume===0)return null;
      this.engine=new DroneSoundEngine(c,{surroundings:false,createPlace:null,destination:this.roomOut});
    }
    const voice=wanted?aircraftVoice(entity.visual_asset_id,sample.rig):null,settings={enabled:true,master:this.volume*ROOM_MASTER,aircraft:0,ambient:0};
    if(wanted!==this.engineKey){
      if(this.engineKey&&!this.engineSwap)this.engineSwap=now+SWAP_S;
      if(this.engineSwap&&now<this.engineSwap||!wanted){this.restRoom(settings,now);if(!wanted&&now>=(this.engineSwap??0))this.engineKey=this.engineSwap=null;return wanted?{}:null;}
      this.engineSwap=null;this.engineKey=wanted;
      if(this.engine.profile!==voice.profile)this.engine.setAircraft(voice.profile);
      this.engineMemory=soundMemory(voice.profile);
    }else this.engineSwap=null;
    const inside=sample.cockpit?(sample.place?.inside==='cabin'?'cabin':'cockpit'):null;
    const grounded=entity.grounded===true||entity.airborne===false||DECK.has(entity.flight_phase??entity.stage);
    const frame=aircraftFrame(voice,entity,{inside,distance:sample.distance,pan:sample.pan,shift:inside?1:this.doppler(wanted,sample.distance),share:between((HEARD_M-sample.distance)/(HEARD_M*.3),0,1),
      seconds:now,rotorRadps:profile.rotorRadps??0,grounded,events:pace<=2,precipitation:sample.place?.precipitation},this.engineMemory);
    // Bouncing between airborne and not does not chatter.
    if(frame.events.length){
      if(now-(this.engineMemory.eventAt??-Infinity)<=EVENT_REST_S)frame.events=[];else this.engineMemory.eventAt=now;
    }
    settings.aircraft=heard*this.aircraftVolume;
    this.engine.update(frame,settings,now);
    return frame;
  }
  restRoom(settings,now){this.engine.update({...SILENT_FRAME,rotors:this.engine.rotors.map(()=>({level:0,blade_pass_hz:0}))},settings,now);}
  // The pilot on foot (cockpit/deck_walk.js): a step each stride, from six takes of one, never the
  // same take twice running. Standing still is silent.
  hearSteps(sample){
    const at=sample?.walk,now=this.context.currentTime;
    if(!at||!Number.isFinite(at.latitude)||!Number.isFinite(at.longitude)){this.walk=null;return;}
    const last=this.walk;
    if(!last){
      this.walk={...at,time:now,owed:0,take:0};
      this.place.prepare?.(...Array.from({length:STEP_FILES},(_,i)=>`FOL_steps_${i+1}`));
      return;
    }
    const gap=now-last.time;
    if(!(gap>0))return;
    const north=(at.latitude-last.latitude)*111320,east=(at.longitude-last.longitude)*111320*Math.cos(at.latitude*Math.PI/180);
    const moved=Math.hypot(north,east);
    // A leap (stepping out of the aircraft, a lift between levels) is not walked.
    const walked=gap>1||moved>8?0:moved,stride=walked/gap>RUN_MPS?RUN_STRIDE_M:STRIDE_M;
    let owed=last.owed+walked,take=last.take;
    if(owed>=stride){
      owed%=stride;
      take=1+(take+Math.floor(Math.random()*(STEP_FILES-1)))%STEP_FILES;
      this.place.play?.(`FOL_steps_${take}`,{gainDb:walked/gap>RUN_MPS?2:0,pan:(Math.random()*2-1)*.15});
    }
    this.walk={...at,time:now,owed,take};
  }
  // The cabin door of the aircraft listened to: heard as it starts to open and to close. A flight by hand reports its
  // door; for every other the door that is drawn is the report.
  doorOf(sample){
    if(sample?.door)return sample.door;
    const model=sample?.doorModel,share=doorShare(model);
    if(share===null){this.doorDrawn=null;return null;}
    if(this.doorDrawn?.model!==model)this.doorDrawn={model,moved:doorListener(),state:share>0?'open':'closed'};
    this.doorDrawn.state=this.doorDrawn.moved(share)??this.doorDrawn.state;
    return this.doorDrawn.state;
  }
  hearDoor(sample){
    const state=this.doorOf(sample),was=this.door;
    this.door=state;
    if(!state){return;}
    if(was===undefined||was===null){this.place.prepare?.('FOL_door_open','FOL_door_close');return;}
    if(state===was)return;
    const inside=Boolean(sample.cockpit),distance=inside?0:sample.distance;
    if(!inside&&!(distance<=DOOR_RANGE_M))return;
    const options={gainDb:inside?0:-20*Math.log10(1+distance/15),pan:inside?0:sample.pan??0};
    if(state==='opening')this.place.play?.('FOL_door_open',options);
    else if(state==='closing')this.place.play?.('FOL_door_close',options);
  }
  // What is remembered of an aircraft between two looks at it: how far it was (for the pitch it
  // is heard at as it closes or opens) and whether it was on the ground (for the landing).
  remember(id,change){
    const seen=this.heard.get(id);
    this.heard.delete(id);this.heard.set(id,{...seen,...change});
    if(this.heard.size>MOTION_MEMORY)for(const key of [...this.heard.keys()].slice(0,this.heard.size-MOTION_MEMORY))this.heard.delete(key);
  }
  // The pitch a listener hears relative to the pitch made, as the distance to the aircraft closes
  // or opens (the camera's own movement included). A jump of the camera is not a speed; and what
  // is played is kept within eight parts in a hundred, a passing aircraft being a colour here and
  // not a measurement.
  doppler(id,distance){
    if(!id||!Number.isFinite(distance))return 1;
    const now=this.context.currentTime,seen=this.heard.get(id);
    let radial=seen?.radial??0;
    if(Number.isFinite(seen?.distance)&&now>seen.heardAt){
      const gap=now-seen.heardAt,raw=(distance-seen.distance)/gap;
      radial=gap>1||Math.abs(raw)>150?0:radial+(raw-radial)*.3;
    }
    this.remember(id,{distance,heardAt:now,radial});
    return between(SPEED_OF_SOUND_MPS/(SPEED_OF_SOUND_MPS+between(radial,-120,120)),.92,1.08);
  }
  // A touchdown and a lift-off, heard where they happen, for the aircraft that have a voice.
  hearEvents(sample){
    if(!sample||sample.timeScale>2)return;      // a day run faster than that is not heard event by event
    const now=this.context.currentTime;
    for(const one of [sample,...(sample.nearby??[])]){
      const e=one?.entity,id=e?.entity_id;
      if(!id||e.kind!=='uam'||!Number.isFinite(one.distance))continue;
      const grounded=e.grounded===true||e.airborne===false||DECK.has(e.flight_phase??e.stage);
      const seen=this.heard.get(id);
      if(seen?.grounded!==undefined&&seen.grounded!==grounded&&now-seen.groundedAt<1.5&&now-(seen.eventAt??-Infinity)>EVENT_REST_S
        &&one.distance<=EVENT_RANGE_M){
        // The room's engine makes the landing and the lift-off of the aircraft it plays.
        if(id!==this.engineKey)this.playEvent(grounded?'evt.touchdown':'evt.liftoff',{distance:one.distance,pan:one===sample?sample.pan:one.pan,inside:Boolean(sample.cockpit)&&one===sample});
        this.remember(id,{eventAt:now});
      }
      this.remember(id,{grounded,groundedAt:now});
    }
  }
  // One of the drawn aircraft sounds (sound_cues.js evt.*), at the aircraft: quieter, duller and a
  // little later from far away; from inside the cabin a low knock through the airframe.
  playEvent(kind,{distance=0,pan=0,inside=false}={}){
    if(!this.enabled||this.hidden||this.disposed||this.context?.state!=='running'||this.volume===0)return false;
    const c=this.context;
    let buffer=this.cueBuffers.get(kind);
    if(buffer===undefined){
      // A sound that cannot be drawn (an audio device at an odd rate) is left out; it must never
      // take the rest of the scene with it.
      try{
        const data=renderCue(kind,{sampleRate:c.sampleRate});
        buffer=c.createBuffer(1,data.length,c.sampleRate);buffer.getChannelData(0).set(data);
      }catch{buffer=null;}
      this.cueBuffers.set(kind,buffer);
    }
    if(!buffer)return false;
    const source=c.createBufferSource(),air=c.createBiquadFilter(),gain=c.createGain(),side=c.createStereoPanner();
    source.buffer=buffer;
    air.type='lowpass';air.Q.value=.5;air.frequency.value=inside?420:between(22000/(1+distance/45),900,8000);
    gain.gain.value=EVENT_OUTPUT*(inside?.6:1/(1+(distance/60)**1.5));
    side.pan.value=inside||!Number.isFinite(pan)?0:between(pan,-1,1);
    source.connect(air);air.connect(gain);gain.connect(side);side.connect(this.master);
    source.onended=()=>{source.disconnect();air.disconnect();gain.disconnect();side.disconnect();};
    source.start(c.currentTime+(inside?0:Math.min(1,distance/SPEED_OF_SOUND_MPS)));
    return true;
  }
  updateTraffic(sample,share=1){
    const now=this.context.currentTime;
    const nearby=(sample?.nearby??[]).filter(s=>s.entity?.entity_id!==this.key)
      .map(s=>({sample:s,profile:this.profileFor(s)}))
      .filter(s=>audible(s.profile)).slice(0,6);
    const ids=new Set(nearby.map(s=>s.sample.entity.entity_id));
    for(const voice of this.traffic){
      if(voice.key&&!ids.has(voice.key)){
        voice.key=null;voice.releaseUntil=now+.8;target(voice.output.gain,0,now,.16);
      }
    }
    for(const {sample:other,profile} of nearby){
      const id=other.entity.entity_id;
      let voice=this.traffic.find(v=>v.key===id)??this.traffic.find(v=>!v.key&&v.releaseUntil<=now);
      if(!voice&&this.traffic.length<6&&this.trafficVolume>0&&this.volume>0){
        voice=makeVoice(this.context,this.master,this.sceneNoise(),this.wave,2+this.traffic.length);
        this.traffic.push(voice);
      }
      if(!voice)continue;
      voice.key=id;
      this.updateVoice(voice,{...other,cockpit:sample.cockpit,place:sample.place},profile,this.trafficVolume*(sample.cockpit?.46:1)*share);
    }
  }
  // The blades of a type, as the flight room has them; made once.
  waveOf(sample){
    const {profile}=aircraftVoice(sample.entity.visual_asset_id,sample.rig);
    this.waves??=new Map();
    let wave=this.waves.get(profile);
    if(!wave)this.waves.set(profile,wave=propellerWave(this.context,profile));
    return wave;
  }
  // `own` is the one aircraft being listened to: it is heard through clearer air than its
  // neighbours, which keep the duller, cheaper voice.
  updateVoice(v,sample,profile,level,own=false){
    const c=this.context,space=profile.timbre==='space',jet=profile.timbre==='jet';
    const response=sample?.entity?.manual ? .10 : .38;
    // In the cruise the blades are a colour under the air going past, not the other way about
    // (about eight decibels down at a full cruise; 2026-12-09 plan, G6).
    // An air taxi (`heard`) is given the figures of the flight room's sound model instead (entity_sound_profile.js).
    const air_taxi=profile.heard??null,rated=air_taxi?air_taxi.level:0;
    const rotor=space?.075:jet?.025:air_taxi?NEIGHBOUR_TONE:.065*(1-.6*profile.cruise);
    // A passing aircraft falls in pitch. Not from inside it, where nothing closes or opens.
    const shift=sample?.cockpit&&own?1:this.doppler(sample?.entity?.entity_id,sample?.distance);
    const inside=sample?.cockpit?(sample.place?.inside==='cabin'?'cabin':'cockpit'):null;
    // What each part is worth at the listener, before they are folded into the
    // one output gain this voice has. An aircraft can be doing any of the three
    // without the others -- rolling with its rotors stopped is exactly the case
    // that used to be silent -- so the output carries the loudest of them and
    // each part is then set to its share of that.
    //
    // This is arranged so nothing changes in the air: with no roll and no servo
    // the presence *is* `profile.level`, every share is one, and each target
    // below is the value it has always been.
    const want={rotor:profile.level,roll:(profile.roll??0)*.42,servo:(profile.servo??0)*.5};
    const presence=Math.max(want.rotor,want.roll,want.servo);
    const share=part=>presence>0?want[part]/presence:0;
    const rotorShare=share('rotor');
    // Coming up from nothing a rotor takes about a second and a half to be heard at its level;
    // once it is running its level follows the flight as quickly as it always did.
    if(!(v.presence>0)&&presence>0)v.settle=.5;else if(v.presence>0&&Math.abs(presence-v.presence)<presence*.5)v.settle=.35;
    v.presence=presence;
    // A passenger sits further from the rotors than the pilot, behind more of the cabin.
    target(v.output.gain,presence*level*(inside==='cabin'?.51:sample.cockpit?.72:1),c.currentTime,v.settle??.35);
    target(v.panner.pan,Number.isFinite(sample.pan)?Math.max(-1,Math.min(1,sample.pan)):0,c.currentTime,.18);
    for(let i=0;i<v.tones.length;i++)target(v.tones[i].frequency,profile.frequency*shift*(space&&i?1.5:1),c.currentTime,response);
    target(v.rotor.gain,rotor*rotorShare,c.currentTime);
    if(air_taxi){
      const wave=this.waveOf(sample);
      if(v.wave!==wave){for(const tone of v.tones)tone.setPeriodicWave(wave);v.wave=wave;}
      target(v.work.frequency,air_taxi.tone_hz,c.currentTime,.3);
    }else{
      if(v.wave!==this.wave){for(const tone of v.tones)tone.setPeriodicWave(this.wave);v.wave=this.wave;}
      target(v.work.frequency,9000,c.currentTime,.3);
    }
    // The drive is as faint under the propellers as it is in the flight room.
    target(v.motor.frequency,air_taxi?air_taxi.motor_hz*shift:profile.frequency*shift*(space?2:jet?7:5.1),c.currentTime,response);
    target(v.motorGain.gain,(space?.012:jet?.015:air_taxi?NEIGHBOUR_TONE*.5*air_taxi.motor/rated:.009+.008*profile.cruise)*rotorShare,c.currentTime);
    // The air over the airframe goes with the square of the speed: little at a hover, most of
    // what is heard at the cruise.
    target(v.airGain.gain,(space?.015:jet?.65:air_taxi?NEIGHBOUR_AIR*air_taxi.air/rated:.19+.34*profile.speed*profile.speed+.1*profile.cruise)*rotorShare,c.currentTime,.4);
    target(v.airFilter.frequency,space?230:jet?500+900*profile.speed:air_taxi?air_taxi.air_hz:500+550*profile.speed,c.currentTime,.4);
    // From inside, the wall takes everything above a few hundred hertz and the rotors are felt
    // through the airframe more than heard through the air (650 Hz at the pilot's seat, 480 Hz
    // in the cabin). Outside, the aircraft being listened to is heard through clear air.
    const open=own||air_taxi?(profile.clarity??profile.cutoff):profile.cutoff;
    target(v.lowpass.frequency,inside?air_taxi?inside==='cabin'?1050:1400:Math.min(profile.cutoff*.62,inside==='cabin'?480:650):open,c.currentTime,.2);
    target(v.flutter.frequency,profile.pulse,c.currentTime,.4);
    target(v.flutterDepth.gain,rotor*(space?.12:jet?.035:air_taxi?.16:.055*(1-.45*profile.cruise))*rotorShare,c.currentTime);
    // Rolling settles like a surface; a servo must not. Its whole character is
    // that it starts and stops with the movement, so it is given a short time
    // constant and a pitch that rises with how fast the nacelles are being
    // driven, which is what an actuator under load actually does.
    target(v.rollGain.gain,.85*share('roll'),c.currentTime,.25);
    target(v.rollFilter.frequency,115+(profile.roll??0)*250,c.currentTime,.3);
    target(v.servoGain.gain,.6*share('servo'),c.currentTime,.06);
    target(v.servo.frequency,152+(profile.servoRate??0)*118,c.currentTime,.08);
    target(v.servoFilter.frequency,760+(profile.servoRate??0)*540,c.currentTime,.08);
  }
  playEffect(kind='click'){
    if(this.resting&&this.enabled&&!this.hidden&&!this.disposed&&this.effects&&this.context?.state==='suspended'){
      void this.context.resume().then(()=>{if(this.context?.state==='running')this.playEffect(kind);}).catch(()=>{});
      return true;
    }
    if(!this.enabled||this.hidden||this.disposed||this.context?.state!=='running'||!this.effects)return false;
    const patterns={click:[[0,720,.025,.085]],request:[[0,560,.05,.12],[.085,820,.07,.12]],received:[[0,880,.07,.14],[.12,1175,.11,.12]],error:[[0,340,.10,.12],[.16,270,.14,.10]]};
    const notes=patterns[kind];if(!notes)return false;
    const now=this.context.currentTime;
    if(now-(this.effectTimes.get(kind)??-Infinity)<(kind==='click'?.045:.25))return false;
    this.effectTimes.set(kind,now);
    const v=this.effects[this.effectIndex++%this.effects.length];
    v.gain.gain.cancelScheduledValues(now);v.gain.gain.setValueAtTime(0,now);v.tone.frequency.cancelScheduledValues(now);
    for(const [offset,hz,duration,level] of notes){
      const at=now+offset;v.tone.frequency.setValueAtTime(hz,at);
      v.gain.gain.setTargetAtTime(level,at,.003);v.gain.gain.setTargetAtTime(0,at+duration,.012);
    }
    if(this.resting)this.sleepAfter(REST_SLEEP_MS);
    return true;
  }
  async destroy(){
    this.carrierAudio?.close();this.carrierAudio=null;
    this.engine?.close();this.engine=null;
    this.disposed=true;this.enabled=false;this.version++;clearTimeout(this.suspendTimer);clearTimeout(this.restTimer);
    for(const v of [...this.voices,...this.traffic,...(this.ambient?[this.ambient]:[]),...(this.effects??[])]){for(const source of v.sources)source.stop();for(const node of v.nodes)node.disconnect();}
    try{this.place?.close();}catch{}
    this.placeBus?.disconnect();this.ceiling?.disconnect();this.duckGain?.disconnect();this.roomOut?.disconnect();this.roomDuck?.disconnect();this.place=this.placeBus=null;
    this.voices=[];this.master?.disconnect();this.limiter?.disconnect();
    await this.context?.close().catch(()=>{});
  }
}
