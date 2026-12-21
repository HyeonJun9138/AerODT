import {correctMotion,forecastMotion,opticalConfidence} from './camera_motion_estimate.js';

// Only distinct camera exposures can confirm a map object. Retain the most
// recent observation separately from its brief, explicitly aged display.
const vehicles = new Set([2, 11, 12]);
const detailOnly = new Set(['perspective_foot', 'perspective_wheels', 'canine_ground', 'optical_lamp_pair']);
const isFacade = t => t.label === 5 && (t.building || t.wallFaces?.length);
const position = t => t.bodyWorld ?? t.world;
const smooth = x => {const p=Math.max(0,Math.min(1,x));return p*p*(3-2*p);};
const roadUser = t => t.label===1 || vehicles.has(t.label);

function corroborated(t) {
  if (t.positionKind === 'map_optical_landmark' || t.building) return true;
  if(t.label===14&&t.instance&&t.positionKind==='canine_ground'&&
      t.imageRegion?.detector==='canine_zoom'&&t.q>=.43)return true;
  if ((t.cameras?.length ?? 0) < 2) return false;
  return t.instance || t.positionKind === 'optical_lamp_pair' || isFacade(t);
}

function grace(t, period, covered) {
  if (isFacade(t)) return 1.5;
  if (t.label === 13 && t.positionKind === 'optical_lamp_pair') return 1.3;
  if(t.label===14 && (t.positionKind==='canine_patch'||t.imageRegion?.detector==='canine_zoom'||t.hits>=2))return 1.25;
  if (covered) return .65;
  if (t.hits < 3 || t.motion === 'unknown') return .15;
  if (t.positionKind === 'center') return t.instance ? .15 : .09;
  if (detailOnly.has(t.positionKind)) return 1.22;
  // At a low camera rate, a single missed exposure can already span half
  // a second. Mature road tracks get a short gap, even while stationary.
  return Math.min(.65, Math.max(t.hits >= 4 ? .46 : .26, 2.2 * period));
}

function sameKind(a,b) {
  return a.label===b.label || (vehicles.has(a.label)&&vehicles.has(b.label));
}

function recordNeighbours(fresh, states, time) {
  // If two nearby IDs had independent centres in the last actual exposure,
  // they can still be separate people when one briefly loses its outline.
  const road = fresh.filter(roadUser);
  for(const t of road){
    const neighbours=states.get(t.id).neighbours;
    if(neighbours)for(const [id,stamp] of neighbours)if(time-stamp>.8)neighbours.delete(id);
  }
  for(let i=0;i<road.length;i++)for(let j=i+1;j<road.length;j++){
    const a=road[i],b=road[j];
    if(!sameKind(a,b))continue;
    const p=position(a),q=position(b),d=Math.hypot(p[0]-q[0],p[2]-q[2]);
    if(d>2.5 || d<(a.instance&&b.instance ? .65 : 1.35))continue;
    for(const [one,other] of [[a,b],[b,a]])(states.get(one.id).neighbours??=new Map()).set(other.id,time);
  }
}

function replaced(t, state, occupied, time) {
  if(t.label!==1&&!vehicles.has(t.label))return false;
  const p = position(t);
  return occupied.some(other => {
    if (other.id===t.id || !sameKind(t,other) || time-(state.neighbours?.get(other.id)??-Infinity)<=.8) return false;
    const q = position(other);
    return Math.hypot(p[0] - q[0], p[2] - q[2]) < (t.label === 1 ? 1.3 : 1.6);
  });
}

export class CameraTrackVisibility {
  constructor() { this.states=new Map();this.aliases=new Map();this.clear(); }
  clear() { this.states.clear();this.aliases.clear();this.time=null;this.period=.08; }
  displayId(id){return this.aliases.get(id)??id;}
  reconnect(tracks,time){
    const fresh=tracks.filter(t=>roadUser(t)&&!t.age&&position(t)?.every(Number.isFinite));
    const rawIds=new Set(fresh.map(t=>t.id));
    for(const [raw,id] of this.aliases)if(rawIds.has(raw)&&rawIds.has(id))this.aliases.delete(raw);
    const visible=new Set(fresh.map(t=>this.displayId(t.id)));
    const hidden=[...this.states.values()].filter(s=>s.shadow&&s.filter&&s.confirmed&&
      !visible.has(s.track.id)&&time-s.last>=.24&&time-s.last<=2.65);
    if(!hidden.length)return;
    const pairs=[];
    for(const t of fresh){
      if(this.aliases.has(t.id)||this.states.get(t.id)?.confirmed||!t.instance||
          !(t.hits>=2||t.cameras?.length>=2))continue;
      for(const s of hidden){
        if(s.track.label!==t.label||this.states.get(t.id)?.first<=s.last)continue;
        const expected=forecastMotion(s.filter,time),p=position(t);
        const gate=Math.min(t.label===1?2.05:3.4,(t.label===1?.6:1)+1.55*expected.sigma);
        const residual=Math.hypot(p[0]-expected.world[0],p[2]-expected.world[2]);
        if(residual>gate||Math.abs(p[1]-expected.world[1])>(t.label===1?.78:1.35))continue;
        const a=s.track.colour,b=t.colour;
        const colour=a&&b?Math.hypot(...a.map((c,i)=>c-b[i])):0;
        if(colour>82)continue;
        pairs.push({raw:t.id,id:s.track.id,cost:residual/gate+colour/400});
      }
    }
    for(const p of pairs){
      if(pairs.some(o=>o!==p&&(o.raw===p.raw||o.id===p.id)&&o.cost<p.cost+.3))continue;
      for(const [raw,id] of this.aliases)if(id===p.id)this.aliases.delete(raw);
      this.aliases.set(p.raw,p.id);this.states.delete(p.raw);
    }
  }
  observe(tracks, time, pose, behindWall) {
    if (this.time != null) {
      const dt = time - this.time;
      if (dt < 0 || dt > 3.25) this.clear();
      else if (dt > 0) this.period += .25 * (Math.min(1.2, dt) - this.period);
    }
    const previous=this.time;
    this.time = time;
    const nav=Number.isFinite(pose?.east_m)&&Number.isFinite(pose?.north_m);
    if(nav)this.reconnect(tracks,time);
    const fresh=[],missed=new Map(),knownKeys=new Set();
    for (const source of tracks) {
      const id=this.displayId(source.id),t=id===source.id?source:{...source,id};
      if (!position(t)?.every(Number.isFinite)) continue;
      if (t.age > 0) { missed.set(t.id,t); continue; }
      let state = this.states.get(t.id);
      const window = state?.confirmed&&state.count>=3 ? 3.25 : detailOnly.has(t.positionKind) || t.label === 5 ? 1.65 : Math.min(1.6, Math.max(.45, 3 * this.period));
      const adjacent = state && state.last === previous && time - previous <= 1.65;
      if (!state || state.track.label !== t.label || (!adjacent && time - state.last > window)) {
        state = {first:time,last:-Infinity,count:0,confirmed:!nav && !state && t.hits>=3,alpha:1};
        this.states.set(t.id, state);
      }
      const p=position(t),range=nav?Math.hypot(p[0]-pose.east_m,p[2]+pose.north_m):0;
      const confidence=opticalConfidence(t,range);
      if (time !== state.last) {
        state.count++;
        if(nav)state.filter=correctMotion(state.filter,t,pose,range,confidence);
        if(state.missing){state.returnTime=time;state.returnAlpha=state.alpha;}
        state.missing=false;state.shadow=false;state.superseded=false;
      }
      state.last = time;
      state.track = t;
      const weak = t.positionKind === 'center' && !t.instance;
      const guarded=nav&&roadUser(t)&&(confidence<.68||range>28&&confidence<.80);
      const required=guarded?(confidence<.48?5:3):weak?3:2;
      const instant=corroborated(t)&&(!roadUser(t)||!guarded);
      if(!state.confirmed&&(instant||state.count>=required&&time-state.first>=(required>2?.12:.035))){
        state.confirmed=true;state.returnTime=time;state.returnAlpha=nav?.48:1;
      }
      if (state.confirmed) {
        state.alpha=state.returnTime==null?1:state.returnAlpha+(1-state.returnAlpha)*smooth((time-state.returnTime)/.19);
        const estimate=state.filter&&forecastMotion(state.filter,time);
        fresh.push({...t,displayAlpha:state.alpha,trackConfidence:confidence,
          filteredWorld:estimate?.world,positionSigma:estimate?.sigma,rangeRate:state.filter?.rate??0});
      }
    }
    recordNeighbours(fresh,this.states,time);
    for (const t of fresh) knownKeys.add(t.mapKey ?? t.id);
    const shown = [...fresh];
    // The detector may drop the entire row. Only the time of the last real exposure starts this clock.
    const absent=[...this.states.values()].filter(s=>s.confirmed&&s.last<time&&!s.superseded);
    absent.sort((a,b)=>b.last-a.last);
    for(const state of absent){
      const last=state.track,key=last.mapKey??last.id,source=missed.get(last.id);
      if(knownKeys.has(key)||source&&source.label!==last.label)continue;
      const age=Math.max(time-state.last,source?.age??0),landmark=last.positionKind==='map_optical_landmark';
      const mature=state.filter && state.count>=3 && state.last-state.first>=.14;
      const fixed=landmark||last.label===4||last.label===8||Boolean(isFacade(last));
      const guess=state.filter&&forecastMotion(state.filter,time);
      const world=fixed?position(last):guess?.world??position(source??last);
      const hidden=mature&&roadUser(last)&&(source?.wallOnPredictedSightline||behindWall?.(world));
      state.shadow=Boolean(state.shadow||hidden);
      const away=state.filter?.rate>.7;
      let end=grace(last,this.period,source?.busOnPredictedSightline),hold=.55*end;
      if(landmark){hold=1.2;end=2.5;}
      else if(mature&&!isFacade(last)&&last.label!==5){
        hold=state.shadow?.95:away?.65:.42;
        end=hold+(state.shadow?1.7:away?1.32:.92);
      }
      if(age>=end||!source&&!mature&&!landmark&&!isFacade(last)){state.alpha=0;state.missing=true;continue;}
      if(last.label===5&&!isFacade(last))continue;
      const varianceFade=mature&&guess?1-smooth((guess.sigma-1.8)/3.6):1;
      const alpha=(1-smooth((age-hold)/(end-hold)))*varianceFade;
      state.alpha=Math.min(state.alpha,alpha);
      state.missing=true;
      if(state.alpha<=.012)continue;
      const retained={...last,world,bodyWorld:last.bodyWorld?world:null,age,imageRegion:null,perspectiveRows:[],
        surfaceIds:[],observedWalls:undefined,coasting:!fixed,remembered:fixed,
        displayAlpha:state.alpha,rangeRate:state.filter?.rate??0,positionSigma:guess?.sigma,filteredWorld:guess?.world,
        occludedByBuilding:state.shadow};
      if(replaced(retained,state,shown,time)){state.superseded=true;continue;}
      shown.push(retained);
      knownKeys.add(key);
    }
    for (const [id,state] of this.states) if (time - state.last > 3.25) this.states.delete(id);
    for(const [raw,id] of this.aliases)if(!this.states.has(id))this.aliases.delete(raw);
    return shown;
  }
}
