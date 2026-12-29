import {LABEL_FADE_MS,labelFadeAlpha,labelDistanceAlpha} from './label_fade.js';
import {GroundHeight,reachFor} from './overlay_reach.js';

const valueOf=(property,time)=>property?.getValue ? property.getValue(time) : property;
// What an entity's inputs were when they were last read, kept until Cesium says
// they changed. Cesium raises the entity's `definitionChanged` for a new
// graphics object or property and for a property's own setValue (through its
// graphics); a constant property hands out copies, so nothing else can change
// its value. An object without that event -- a plain one -- is read in full
// on every pass, exactly as before. Records are per memo: one fade never
// trusts another's reading.
export function entityInputs(memo,entity){
  let record=memo.get(entity);
  if(record===undefined){
    const event=entity?.definitionChanged;
    record=typeof event?.addEventListener==='function'?{changed:true}:null;
    if(record)event.addEventListener(()=>{record.changed=true;});
    memo.set(entity,record);
  }
  return record;
}
// A property whose value is the same at every time, so it can be kept.
export const constantProperty=property=>property?.isConstant===true&&typeof property.getValue==='function';
// How far the camera has travelled, added up pass by pass. Something whose
// distance from the camera was d is now no nearer than d - travelled and no
// further than d + travelled (less a metre, far more than rounding ever
// takes), so a mark found out of its range need not be looked at again while
// that bound keeps it out. Everything is measured again after a 2D view or a
// lost camera.
export const TRAVEL_MARGIN_M=1;
export class CameraTravel {
  constructor(){this.length=0;this.eye=null;this.generation=0;}
  advance(viewer,flat){
    const p=flat?undefined:viewer?.camera?.positionWC;
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||!Number.isFinite(p.z)){
      if(this.eye){this.eye=null;this.generation++;}
      return false;
    }
    if(this.eye){const dx=p.x-this.eye[0],dy=p.y-this.eye[1],dz=p.z-this.eye[2];this.length+=Math.sqrt(dx*dx+dy*dy+dz*dz);}
    else{this.eye=new Float64Array(3);this.generation++;}
    this.eye[0]=p.x;this.eye[1]=p.y;this.eye[2]=p.z;
    return true;
  }
  // Whether a mark measured `distance` away when the camera had travelled
  // `at` is still certainly outside [near, far].
  outside(distance,at,near,far){
    const moved=this.length-at+TRAVEL_MARGIN_M;
    return distance-moved>far||distance+moved<near;
  }
}
// Resolve ordinary captions together across both layers. Warnings, editor
// helpers and the underlying pick targets never enter the collision pass.
function captionRule({route, ports, editing}, entity) {
  const hit = entity.aerodtRoute;
  if (hit) {
    if (hit.kind === 'link' && entity.point) return null; // building warning
    if ((route.hovered?.kind === hit.kind && route.hovered.id === hit.id) ||
        (hit.kind === 'node' && [route.selected, route.previewPair?.from, route.previewPair?.to].includes(hit.id))) return {rank:6};
    if (hit.kind === 'link') return {rank:1, limit:editing ? Infinity : 2900};
    if (route.placed?.get(hit.id)?.node.kind === 'fato') return {rank:4, anchor:hit.id, limit:editing ? Infinity : 1900};
    const junction = route.markers?.get(hit.id)?.junction;
    return {rank:junction ? 3 : 2, limit:editing ? Infinity : junction ? 18000 : 9800};
  }
  const match = /^vertiport:(.+):(marker|name)$/.exec(entity.id);
  if (!match) return null;
  const id = match[1], pair = ports.flightEndpoints;
  const focused = ports.selected === id || ports.hovered === id || ports.scopeMarkers?.has(id) || pair?.from === id || pair?.to === id;
  return {rank:focused ? 7 : 5, port:match[2] === 'marker'};
}

// CSS pixels, like Cesium pixelOffset. Estimate at full font size, including
// the optional altitude row, so zooming text in never covers the next name.
function captionBox(label, time, point, rank) {
  const lines = String(valueOf(label.text,time) ?? '').split('\n');
  const em = Number(/([\d.]+)px/.exec(valueOf(label.font,time))?.[1] ?? 12) * (valueOf(label.scale,time) ?? 1);
  let width = 0;
  for (const line of lines) {
    let units = 0;
    for (const letter of line) units += letter.charCodeAt(0) < 128 ? .61 : 1;
    width = Math.max(width, units * em);
  }
  const padding = rank < 4 ? 10 : 3;
  return {x:point.x, y:point.y, w:width + 12 + padding * 2, h:lines.length * em * 1.15 + 6 + padding};
}

// How long a name takes to come or go when room is made for it or taken, in a picture whose view never rests.
const GIVE_WAY_MS = 200;

const overlaps = (a,b) => Math.abs(a.x-b.x)*2 < a.w+b.w && Math.abs(a.y-b.y)*2 < a.h+b.h;

// Segment versus an axis-aligned box. Test the two screen axes and then
// the normal to the line, so even a shallow diagonal misses the caption.
function crosses(start, end, rect) {
  const dx=end.x-start.x, dy=end.y-start.y;
  const x=rect.x-start.x, y=rect.y-start.y;
  return Math.abs(2*x-dx) <= rect.w+Math.abs(dx) && Math.abs(2*y-dy) <= rect.h+Math.abs(dy) &&
    2*Math.abs(x*dy-y*dx) <= rect.w*Math.abs(dy)+rect.h*Math.abs(dx);
}

// The overview needs the network silhouette. Near a deck, only project
// the legs meeting its named pads. Reuse the projection at every shared node.
function captionPaths(scene, route, entries) {
  if (!route.network?.links || !route.markers || route.visible === false) return [];
  const overview = entries.some(e=>e.port && e.rank === 5);
  const pads = new Set(entries.filter(e=>e.anchor).map(e=>e.anchor));
  if (!overview && !pads.size) return [];
  const points = new Map(), paths = [];
  const project = id => {
    if (!points.has(id)) {
      const p = route.markers.get(id)?.position;
      points.set(id,p && scene.cartesianToCanvasCoordinates(p));
    }
    return points.get(id);
  };
  for (const {id,from,to} of route.network.links) {
    const local = pads.has(from) || pads.has(to);
    if (!overview && !local) continue;
    // A shallow view can put the crest far above the chord. Only the few
    // paths at a visible pad need their actual sampled curve projected.
    const samples = local && route.lines?.get(id)?.world;
    if (samples) {
      let previous;
      for (const sample of samples) {
        const current = scene.cartesianToCanvasCoordinates(sample);
        if (previous && current) paths.push([previous,current]);
        previous = current;
      }
      continue;
    }
    const a = project(from), b = project(to);
    if (a && b) paths.push([a,b]);
  }
  return paths;
}

// Presentation only: keep label colours, picking and operator visibility intact.
// Weak keys release annotations when their route or vertiport is rebuilt.
export class InfrastructureLabelFade {
  // `started` counts the fades that began, so a caller can tell an idle pass
  // from one that has a fade to finish.
  constructor(C) {this.C=C;this.states=new WeakMap();this.started=0;this.ignorePreserved=false;this.ground=new GroundHeight(C);
    this.inputs=new WeakMap();this.travel=new CameraTravel();
    // The plates that are drawn but only partly there. Each still has a depth of its own, which a cloud drawn after them
    // has to look past (low_clouds.js).
    this.faint=[];}
  // `taken`: what lies over the picture ({left, top, right, bottom}, CSS px), where no name goes: the instruments and the
  // aircraft of a flight. The view of a flight never rests, so there a name keeps its place for as long as that is free,
  // comes and goes softly, and that of a vertiport looks for room above its own place too.
  beginLayout(viewer, route, ports, editing = false, taken = null) {
    const scene = viewer.scene;
    if (!scene?.cartesianToCanvasCoordinates || !scene.canvas?.clientWidth) return;
    this.layout = {scene, route:route ?? {}, ports:ports ?? {}, editing, entries:[], pins:[], time:viewer.clock?.currentTime, taken};
  }
  // How much of a name is there while it gives way or comes back. `moved`: it begins anew at another place.
  soften(state,shown,moved,now) {
    const step = (now - (state.sharedAt ?? now)) / GIVE_WAY_MS;
    const share = Math.max(0, Math.min(1, (moved ? 0 : state.share ?? (shown ? 1 : 0)) + (shown ? step : -step)));
    state.share = share; state.sharedAt = now;
    if (share !== (shown ? 1 : 0)) this.started++;
    return share*share*(3-2*share);
  }
  writeOpacity(label,state,alpha) {
    if (state.alpha === alpha) return;
    label.translucencyByDistance = new this.C.NearFarScalar(0,alpha,1e12,alpha);
    state.alpha = alpha;
  }
  queueCaption(rule,label,state,position,distance,alpha) {
    const layout = this.layout, limit = rule.limit;
    if (Number.isFinite(limit)) alpha *= 1 - Math.max(0, (distance / limit - .8) * 5);
    const away = () => {state.share = 0; this.writeOpacity(label,state,0);};
    if (!(alpha > 0)) return away();
    const point = layout.scene.cartesianToCanvasCoordinates(position);
    if (!point || !Number.isFinite(point.x + point.y)) return away();
    const {clientWidth,clientHeight} = layout.scene.canvas;
    if (point.x < -30 || point.x > clientWidth+30 || point.y < -30 || point.y > clientHeight+30) return away();
    const box = captionBox(label,layout.time,point,rule.rank);
    layout.entries.push({...rule,box,label,state,alpha,distance,position});
    if (rule.port || rule.anchor) layout.pins.push({x:point.x,y:point.y,w:14,h:14});
  }
  finishLayout() {
    if (!this.layout) return;
    const {scene, route, ports, entries, pins, time, editing, taken, now} = this.layout, soft = Boolean(taken);
    this.layout = null;
    this.faint = [];
    const C = this.C, width = scene.canvas.clientWidth, height = scene.canvas.clientHeight;
    // The names of the vertiports stand where they are (vertiport_names.js): everything else makes room for them.
    const occupied = (ports?.nameBoxes?.() ?? []).map(({x,y,width:w,height:h}) => ({x:x+w/2,y:y+h/2,w:w+4,h:h+4}));
    const paths = captionPaths(scene,route,entries);
    const covered = (taken ?? []).map(({left,top,right,bottom}) => ({x:(left+right)/2, y:(top+bottom)/2, w:right-left, h:bottom-top}));
    entries.sort((a,b) => b.rank - a.rank || a.distance - b.distance);
    for (const {rank,port,box,label,state,alpha,distance,position} of entries) {
      const offset = valueOf(label.pixelOffset,time) ?? {x:0,y:-12};
      const top = C.VerticalOrigin && valueOf(label.verticalOrigin,time) === C.VerticalOrigin.TOP;
      const move = (rank === 4 || (port && rank === 5)) && C.Cartesian2;
      const lift = soft && !move && rank >= 5 && C.Cartesian2;
      const gap = port ? 10 : 14;
      const right = box.w/2+gap;
      const choices = [];
      if (move) {
        const sides = [[right,box.h/2],[-right,box.h/2]], rows = [[0,-gap],[0,gap+box.h]];
        choices.push(...(port ? sides : rows), ...(port ? rows : sides),
          [right,-gap/2],[-right,-gap/2],[right,box.h+gap/2],[-right,box.h+gap/2]);
      } else if (lift) {
        // Its own place is the one its layer gave it, not the one it was moved to here.
        if (state.put?.dx !== offset.x || state.put.dy !== offset.y) {state.own = {dx:offset.x,dy:offset.y}; state.kept = null;}
        for (let row = 0; row < 4; row++) choices.push([state.own.dx, state.own.dy-row*(box.h+2)]);
      } else choices.push([offset.x,offset.y]);
      // A camera level with several pads can project the full bundle
      // across both rows. Try the next clear row before accepting overlap.
      if (move && rank === 4) {
        const above = -gap-box.h, below = gap+2*box.h;
        const outside = right + box.h;
        choices.push([0,above],[0,below],[right,above],[-right,above],[right,below],[-right,below],
          [outside,above],[-outside,above],[outside,below],[-outside,below]);
      }
      let best, cost = Infinity;
      const placed = (dx,dy) => ({...box,x:box.x+dx,y:box.y+dy+(top ? 1 : -1)*box.h/2});
      const blocked = rect => covered.some(other=>overlaps(rect,other)) || (rank < 6 &&
        (rect.x < rect.w/2 || rect.x > width-rect.w/2 || rect.y < rect.h/2 || rect.y > height-rect.h/2 ||
          occupied.some(other=>overlaps(rect,other)) || pins.some(pin=>overlaps(rect,pin))));
      const kept = soft && state.kept;
      if (kept) {
        const rect = placed(kept.dx,kept.dy);
        if (!blocked(rect)) best = {rect,dx:kept.dx,dy:kept.dy};
      }
      for (const [dx,dy] of best ? [] : choices) {
        const rect = placed(dx,dy);
        if (blocked(rect)) continue;
        let hits = 0;
        // Only pads may have to choose the least crowded side. In the
        // editor link captions stay available even along their own stroke.
        const avoid = (port && rank === 5) || (rank < 4 && !editing);
        if (move || avoid) for (const [a,b] of paths) {
          if (!crosses(a,b,rect)) continue;
          hits++;
          if (hits >= cost || avoid) break;
        }
        if (avoid && hits) continue;
        if (hits < cost) {best = {rect,dx,dy}; cost = hits;}
        if (!hits) break;
      }
      if (best) {
        occupied.push(best.rect);
        if (alpha < .97) this.faint.push({position,distance,alpha,dx:best.rect.x-box.x,dy:best.rect.y-box.y,w:box.w,h:box.h});
        if ((move || lift) && (best.dx !== offset.x || best.dy !== offset.y)) label.pixelOffset = new C.Cartesian2(best.dx,best.dy);
      }
      if (!soft) {this.writeOpacity(label,state,best ? alpha : 0); continue;}
      const moved = best && kept && (kept.dx !== best.dx || kept.dy !== best.dy);
      if (best) state.kept = state.put = {dx:best.dx,dy:best.dy};
      this.writeOpacity(label,state,alpha*this.soften(state,Boolean(best),moved,now ?? 0));
    }
    // Where names stand now ({x, y, w, h} round their middles): those of the aircraft keep off them (entity_scene.js).
    this.taken = occupied;
  }
  // Fade everything in again from nothing. Nothing else is remembered here:
  // opacity is written as translucencyByDistance and the label's own colours
  // are never touched, so there is no full-strength value to lose.
  restart() {this.states=new WeakMap();this.ignorePreserved=true;this.restartSlices=null;this.travel.generation++;}
  // GroundHeight keys its answer by the place as text; a pass asks once per
  // layer from the same place, and the same numbers are the same text.
  heightOver(viewer) {
    const place=viewer?.camera?.positionCartographic,mode=viewer?.scene?.mode,tiles=viewer?.scene?.globe?.tilesLoaded,last=this.lastGround;
    if(last&&last.longitude===place?.longitude&&last.latitude===place?.latitude&&last.height===place?.height&&last.mode===mode&&last.tiles===tiles)return last.value;
    const value=this.ground.read(viewer);
    this.lastGround={longitude:place?.longitude,latitude:place?.latitude,height:place?.height,mode,tiles,value};
    return value;
  }
  // `slice` ({index,count}, optional) takes every count-th entity, starting at
  // `index`, so that one pass can be spread over `count` frames: the entities
  // it takes are faded exactly as a whole pass at this `now` would fade them.
  // Without it the whole list is taken, as it always was.
  update(entities,viewer,now,enabled=true,scaleFloor=0,fadeMs=LABEL_FADE_MS,includePoints=false,slice=null) {
    const C=this.C,time=viewer.clock?.currentTime,scene=viewer.scene;
    // Names that ask for it (the route network's) are read from nearer as the camera
    // comes down, so a low view is not a band of text along the horizon (overlay_reach.js).
    const height=this.heightOver(viewer);
    const flat=scene.mode===C.SceneMode?.SCENE2D;
    const bounded=this.travel.advance(viewer,flat),generation=this.travel.generation,travelled=this.travel.length;
    if (this.layout) this.layout.now = now;
    // The camera does not move during a pass: read where it is once, on first need.
    let eye,ordinal=-1;
    const jewels=includePoints?this.layout?.ports?.jewels?.share??0:0;
    const step=slice?.count>1?slice.count:1,offset=step>1?slice.index:0;
    for(const entity of entities){
      if(step>1&&(++ordinal)%step!==offset)continue;
      const inputs=entityInputs(this.inputs,entity);
      if(inputs?.changed){inputs.changed=false;inputs.label=undefined;inputs.point=undefined;}
      for(let index=0;index<(includePoints?2:1);index++){
        let kept=index===0?inputs?.label:inputs?.point;
        if(kept===undefined){
          const label=index===0?entity.label:entity.point;
          kept=label?{label,constant:false,position:undefined,range:undefined,distance:0,at:0,generation:-1,state:null}:null;
          if(kept&&inputs&&constantProperty(entity.position)&&constantProperty(label.distanceDisplayCondition)){
            kept.constant=true;kept.position=valueOf(entity.position,time);kept.range=valueOf(label.distanceDisplayCondition,time);
          }
          if(inputs){if(index===0)inputs.label=kept;else inputs.point=kept;}
        }
        if(!kept)continue;
        // Out of its range and already at nothing: while the camera has not
        // travelled far enough to bring it within range, this pass would
        // change nothing. The range is the one this pass would use.
        if(bounded&&kept.generation===generation&&kept.state.shown===false&&kept.state.alpha===0&&
          this.travel.outside(kept.distance,kept.at,kept.range.near,entity.aerodtReach?reachFor(kept.range.far,height):kept.range.far))continue;
        const label=kept.label;
        const position=kept.constant?kept.position:valueOf(entity.position,time);
        const range=kept.constant?kept.range:valueOf(label.distanceDisplayCondition,time);
        let shown=enabled && entity.show!==false && entity.isShowing!==false && valueOf(label.show,time)!==false;
        let distanceAlpha=1,distance;
        if(shown && position && range){
          distance=flat
            ? viewer.camera.positionCartographic.height
            : C.Cartesian3.distance(eye??=viewer.camera.positionWC,position);
          const far=entity.aerodtReach?reachFor(range.far,height):range.far;
          shown=distance>=range.near && distance<=far;
          // A port marker spans from the deck handoff all the way to orbit.
          // Its near fade belongs to the handoff, not 15% of that entire span.
          distanceAlpha=range.near>0 && entity.id?.endsWith?.(':marker') ?
            Math.min(labelDistanceAlpha(distance,range.near,Infinity),labelDistanceAlpha(distance,0,far)) :
            labelDistanceAlpha(distance,range.near,far);
        }
        let state=this.states.get(label);
        if(!state){state=shown&&entity.aerodtPreserveFade&&!entity.aerodtInfrastructureFadeConsumed&&!this.ignorePreserved?
          {shown:true,start:now-fadeMs,duration:fadeMs,alpha:null}:{shown:false,alpha:null};this.states.set(label,state);}
        // The length is fixed when the fade begins, so a label that started
        // appearing on the slow arrival curve is not jerked onto a faster one
        // half way up.
        if(shown && !state.shown){state.start=now;state.duration=fadeMs;this.started++;}
        state.shown=shown;
        // The scale only counts against a floor.
        const scaleAlpha=scaleFloor>0?labelFadeAlpha(((valueOf(label.scale,time)??1)-scaleFloor)/.15*LABEL_FADE_MS):1;
        let alpha=shown ? labelFadeAlpha(now-state.start,state.duration)*distanceAlpha*scaleAlpha : 0;
        // From high up a vertiport is a light, and its round mark gives way by the same share (vertiport_lights.js).
        if(index===1&&jewels>0&&entity.id?.endsWith?.(':marker')&&!entity.id.includes('__preview__'))alpha*=1-jewels;
        const rule = index === 0 && this.layout && alpha > 0 && position && captionRule(this.layout,entity);
        if (rule) this.queueCaption(rule,label,state,position,distance ?? 0,alpha);
        else this.writeOpacity(label,state,alpha);
        // Settled at nothing: remember how far away it was, for the bound above.
        kept.generation=-1;
        if(bounded&&kept.constant&&position&&range&&!state.shown&&state.alpha===0){
          kept.distance=distance??C.Cartesian3.distance(eye??=viewer.camera.positionWC,position);
          kept.at=travelled;kept.generation=generation;kept.state=state;
        }
      }
      entity.aerodtInfrastructureFadeConsumed=true;
    }
    // After a restart a spread pass keeps ignoring the refresh hint until every
    // slice has been taken once, as a whole pass ignores it for its one call.
    if(step===1)this.ignorePreserved=false;
    else if(this.ignorePreserved){
      (this.restartSlices??=new Set()).add(offset);
      if(this.restartSlices.size>=step){this.ignorePreserved=false;this.restartSlices=null;}
    }
  }
}
