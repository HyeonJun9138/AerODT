// KADA's lift screw, shoe latches and electric drive. Mechanical effects only.
// Inputs are observations, in simulation time. A stopped/hidden clock cannot keep a motor running.
const clamp = v => Math.max(0, Math.min(1, v));
const MOVING = new Set(['approach','clear','loaded']);
const JOINTS = new Set(['engage','release','lift','lower']);
const LOCKS = new Set(['engage:secured','engage:lift','lift:loaded','lower:release','release:clear']);

export function carrierSignal(sample, previous, now) {
  const {pose, time, speed, distance, pan, level, inside} = sample;
  const phase = pose.phase;
  const same = previous?.equipment === pose.equipment && now >= previous.at &&
    (now-previous.at < .65 || time===previous.time);
  const dt = same ? time-previous.time : 0;
  const fresh = dt > 0 && dt < 2;
  const continued = same && phase === previous.phase;
  const hit = same && fresh && LOCKS.has(previous.phase+':'+phase);
  const at = continued && dt===0 ? previous.at : now;
  let velocity = 0;
  if (MOVING.has(phase)) {
    if (phase==='loaded' && Number.isFinite(speed)) velocity = speed;
    else if (continued && fresh) velocity = Math.abs(pose.travel_m-previous.travel)/dt;
    else if (continued && !dt) velocity = previous.velocity;
  }
  const stale = now-at > .36;
  if (stale || !Number.isFinite(velocity)) velocity=0;
  const drive = clamp(velocity/3);
  const shoes = phase==='engage'||phase==='release';
  const progress = clamp(shoes ? (pose.grip??0) : (pose.lift_m??0)/.18);
  const lifting = !shoes && phase==='lift';
  const power = !stale && JOINTS.has(phase) ? Math.sqrt(4*progress*(1-progress)) : 0;
  const gain = level * (inside ? .42 : 1) * Math.min(1, 13 / Math.max(1,distance)) * clamp((160-distance)/65);
  return {
    equipment:pose.equipment,phase,travel:pose.travel_m,time,at,velocity,hit,pan,inside,gain,
    drive, power, motorHz:power ? (shoes?268: lifting?147:109)*(1+.36*power) : 54+116*drive,
    motor:power*(shoes ? .043 : lifting ? .095 : .066)+Math.sqrt(drive)*(phase==='loaded' ? .082 : .061),
  };
}

// Two independently spatialised voices at most, allocated only when an active unit is in earshot.
export class CarrierAudio {
  constructor(context, destination) {
    this.context=context;
    this.destination=destination;
    this.voices=[];
  }

  makeVoice() {
    const c=this.context, nodes=[], sources=[];
    const connect=(node,to)=>{nodes.push(node);node.connect(to);return node;};
    const gain=to=>{const n=connect(c.createGain(),to);n.gain.value=0;return n;};
    const band=(to,type,hz,q)=>{
      const f=connect(c.createBiquadFilter(),to);f.type=type;f.frequency.value=hz;f.Q.value=q;return f;
    };
    const pan=connect(c.createStereoPanner(),this.destination), out=gain(pan);
    const air=band(out,'lowpass',3800,.65);
    const motor=gain(air), housing=band(motor,'lowpass',820,1.3);
    const drive=connect(c.createOscillator(),housing);
    drive.type='sawtooth';
    // One continuous rough surface feeds tyre rumble, the reduction gear and a short latch impact.
    const noise=c.createBufferSource();
    const buffer=c.createBuffer(1,2*c.sampleRate,c.sampleRate), data=buffer.getChannelData(0);
    let seed=17731;
    for (let i=0;i<data.length;i++) {
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      data[i]=seed/2147483648-1;
    }
    noise.buffer=buffer;noise.loop=true;
    const tyres=gain(air), mesh=gain(air), latch=gain(air), shoe=gain(air);
    const bed=band(tyres,'lowpass',160,.93), whirr=band(mesh,'bandpass',900,3.8);
    noise.connect(bed);noise.connect(whirr);
    // The stop takes the weight first, then the pawl seats in the frame.
    noise.connect(band(shoe,'lowpass',245,4));
    noise.connect(band(latch,'bandpass',1870,4.5));
    noise.connect(band(latch,'bandpass',3280,11));
    const wobble=gain(drive.detune);wobble.gain.value=400;
    noise.connect(band(wobble,'lowpass',23,.6));
    sources.push(noise,drive);nodes.push(noise);
    for (const source of sources) source.start();
    return {nodes,sources,pan,out,air,motor,housing,drive,tyres,mesh,latch,shoe,bed,whirr};
  }

  update(samples, now=this.context.currentTime) {
    const wanted=samples.filter(s=>s.level>0 && s.distance<160 && s.pose?.phase!=='parked').slice(0,2);
    for (const v of this.voices) if (v.id && !wanted.some(s=>s.id===v.id)) {
      v.id=null; v.previous=null;
      v.out.gain.cancelScheduledValues(now);
      v.out.gain.setTargetAtTime(0,now,.035);
    }
    for (const sample of wanted) {
      let v=this.voices.find(v=>v.id===sample.id) ?? this.voices.find(v=>!v.id);
      if (!v) {v=this.makeVoice();this.voices.push(v);}
      const signal=carrierSignal(sample,v.previous,now);
      v.id=sample.id;v.previous=signal;
      const set=(param,value,lag=.055)=>param.setTargetAtTime(value,now,lag);
      set(v.pan.pan,signal.pan??0,.085);
      // A dropped feed must also fade when no more updates arrive.
      v.out.gain.cancelScheduledValues(now);
      set(v.out.gain,signal.gain);
      v.out.gain.setTargetAtTime(0,now+.4,.045);
      set(v.air.frequency,signal.inside?1100:Math.max(1250,4400-sample.distance*19));
      set(v.drive.frequency,signal.motorHz,.075);
      set(v.housing.frequency,signal.motorHz*4.2);
      set(v.motor.gain,.86*signal.motor);
      set(v.tyres.gain,.41*Math.pow(signal.drive,.77));
      set(v.bed.frequency,92+145*signal.drive);
      set(v.mesh.gain,.34*signal.power+.16*signal.drive);
      set(v.whirr.frequency,signal.power?590+570*signal.power:360+880*signal.drive);
      if (signal.hit) {
        v.shoe.gain.cancelScheduledValues(now);
        v.shoe.gain.setValueAtTime(1.25,now);
        v.shoe.gain.setTargetAtTime(0,now+.005,.026);
        v.latch.gain.cancelScheduledValues(now);
        v.latch.gain.setValueAtTime(.36,now+.012);
        v.latch.gain.setTargetAtTime(0,now+.016,.014);
        v.latch.gain.setValueAtTime(.17,now+.065);
        v.latch.gain.setTargetAtTime(0,now+.069,.022);
      }
    }
  }

  close() {
    for (const v of this.voices) {
      for (const source of v.sources)source.stop();
      for (const node of v.nodes)node.disconnect();
    }
    this.voices=[];
  }
}
