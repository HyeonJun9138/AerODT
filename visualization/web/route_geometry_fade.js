import {LABEL_FADE_MS,labelFadeAlpha,labelDistanceAlpha} from './label_fade.js';
import {GroundHeight,reachFor,NAME_REACH,DETAIL_SHARE} from './overlay_reach.js';
import {entityInputs,constantProperty,CameraTravel,TRAVEL_MARGIN_M} from './infrastructure_label_fade.js';
import {liveColour,liveColourChanged} from './settled_annotations.js';
import {overviewShare} from './overview_share.js';
const read=(p,t)=>p?.getValue?p.getValue(t):p;
const same=(a,b)=>a&&b&&['red','green','blue','alpha'].every(k=>a[k]===b[k]);
const differs=(a,b)=>a[0]!==b[0]||a[1]!==b[1]||a[2]!==b[2]||a[3]!==b[3];
// What a graphics object without a distance condition of its own is drawn within.
const WHOLE_RANGE=Object.freeze({near:0,far:260000});
// A mesh is whole while it is nearer than the start of that range's outer fade band.
const MESH_WHOLE_WITHIN=WHOLE_RANGE.far-Math.max(1,(WHOLE_RANGE.far-WHOLE_RANGE.near)*.15)-2*TRAVEL_MARGIN_M;

// A waypoint marker is drawn from this share of the distance its lines are: a line that
// is nearly gone should not still be strung with rings.
export const POINT_REACH=.62;
// Updates presentation attributes only. Never rebuild the network during a fade.
export class RouteGeometryFade {
  // `started` counts the fades that began (see InfrastructureLabelFade).
  constructor(C) {this.C=C;this.states=new WeakMap();this.colors=new WeakMap();this.started=0;this.ground=new GroundHeight(C);
    this.ignorePreservedGeometry=false;this.ignorePreservedMeshes=false;
    // What each entity and mesh was drawn from when last read (InfrastructureLabelFade).
    this.inputs=new WeakMap();this.meshInputs=new WeakMap();this.hiddenMeshes=new WeakMap();this.wholeGroups=new WeakMap();this.travel=new CameraTravel();}
  // Fade everything in again from nothing, without forgetting what colour
  // anything is. The two are separate on purpose: `states` is the clock, and
  // throwing it away restarts the fade, which is what an arrival wants.
  // `colors` is what each thing looks like at full strength, read once from
  // the layer and multiplied by the fade ever since. Throw THAT away while
  // something is faded out and its full strength is recorded as transparent -
  // the fade then multiplies nothing by the curve and it never comes back.
  restart() {this.states=new WeakMap();this.hiddenMeshes=new WeakMap();this.ignorePreservedGeometry=true;this.ignorePreservedMeshes=true;this.restartSlices=null;this.travel.generation++;}
  // `reach` shortens how far a waypoint or a line is drawn from as the camera comes
  // down (overlay_reach.js). A corridor is not asked to: it fades along its own length
  // in its shader, so one end can be near and the other gone.
  alpha(key,position,range,viewer,now,visible,fadeMs=LABEL_FADE_MS,preserveFade=false,reach=0) {
    return this.alphaIn(null,key,position,range,viewer,now,visible,fadeMs,preserveFade,reach);
  }
  // `alpha`, with what a pass reads only once (whether the map is flat, the
  // eye, the height over the ground) taken from `pass`; read here without one.
  alphaIn(pass,key,position,range,viewer,now,visible,fadeMs=LABEL_FADE_MS,preserveFade=false,reach=0) {
    const distance=(pass?pass.flat:viewer.scene.mode===this.C.SceneMode.SCENE2D)?viewer.camera.positionCartographic.height:
      position?this.C.Cartesian3.distance(pass?(pass.eye??=viewer.camera.positionWC):viewer.camera.positionWC,position):0;
    if(reach)range={near:range.near,far:reachFor(range.far,pass?pass.height:this.ground.read(viewer))*reach};
    this.measured=distance;
    const inside=visible&&distance>=range.near&&distance<=range.far;
    let state=this.states.get(key);
    if(!state){state=inside&&preserveFade?{visible:true,start:now-fadeMs,duration:fadeMs}:{visible:false};this.states.set(key,state);}
    // The length is fixed when the fade begins; see InfrastructureLabelFade.
    if(inside&&!state.visible){state.start=now;state.duration=fadeMs;this.started++;}
    state.visible=inside;
    return inside?labelFadeAlpha(now-state.start,state.duration)*labelDistanceAlpha(distance,range.near,range.far):0;
  }
  // A line is as near as its nearest end: one that starts beside the camera is not
  // dimmed for where it goes.
  nearest(positions,viewer) {
    if(!positions?.length)return undefined;
    const eye=viewer.camera?.positionWC,distance=this.C.Cartesian3.distance;
    let best=positions[Math.floor(positions.length/2)];
    if(!eye||positions.length<2)return best;
    let least=distance(eye,best);
    for(const candidate of [positions[0],positions[positions.length-1]]){
      const d=distance(eye,candidate);if(d<least){least=d;best=candidate;}
    }
    return best;
  }
  // `live`: the colour belongs to a line or a solid that Cesium draws as one of a batch (a polyline's or a
  // cylinder's colour material). Handing Cesium a new constant for it makes it build the whole batch again for
  // every step of a fade (PolylineVisualizer: geometry changed, taken out, put back, a new Primitive whose geometry
  // the workers make anew): following an aircraft over the routes, where lines cross their fade band all the time,
  // was 47 batches built in six seconds and 1,500 messages from the geometry workers to the main thread
  // (2026-12-17). A colour that says it may change is read by the batch every frame and written into that line's
  // own colour attribute, and nothing is built: the property is handed over once and its colour is changed in place.
  // Each change is counted (settled_annotations.js), so that a batch none of whose colours changed is not read at all.
  tint(owner,field,alpha,time,live=false) {
    let fields=this.colors.get(owner);
    if(live&&this.C.CallbackProperty&&this.C.ColorMaterialProperty&&owner instanceof this.C.ColorMaterialProperty){
      const held=fields?.get(field);
      // Still the property handed over: its colour is brought to this strength where it is.
      if(held?.property&&owner[field]===held.property){
        if(held.alpha!==alpha){held.applied.alpha=held.base.alpha*alpha;held.alpha=alpha;liveColourChanged();}
        return;
      }
      const current=read(owner[field],time);if(!current||!Number.isFinite(current.alpha))return;
      if(!fields){fields=new Map();this.colors.set(owner,fields);}
      // A colour the layer gave since is the new full strength; the one left here is still the old one faded.
      const base=held&&same(current,held.applied)?held.base:this.C.Color.clone(current);
      const applied=this.C.Color.clone(base);applied.alpha*=alpha;
      const property=liveColour(new this.C.CallbackProperty((_time,result)=>this.C.Color.clone(state.applied,result),false));
      const state={base,applied,alpha,property};
      // Another full strength from the layer (RouteLayer.restyle), at the strength the fade has reached.
      property.repaint=color=>{
        state.base=this.C.Color.clone(color);state.applied=this.C.Color.clone(color);state.applied.alpha*=state.alpha;
        liveColourChanged();
        return true;
      };
      owner[field]=property;
      fields.set(field,state);
      return;
    }
    const current=read(owner?.[field],time);if(!current||!Number.isFinite(current.alpha))return;
    if(!fields){fields=new Map();this.colors.set(owner,fields);}
    let state=fields.get(field);
    if(state&&state.alpha===alpha&&same(current,state.applied))return;
    if(!state||!same(current,state.applied))state={base:this.C.Color.clone(current)};
    const target=this.C.Color.clone(state.base);target.alpha*=alpha;
    if(!same(current,target))owner[field]=target;
    state.applied=target;state.alpha=alpha;fields.set(field,state);
  }
  // `slice` ({index,count}, optional) takes every count-th entity, starting at
  // `index`, as InfrastructureLabelFade.update does.
  update(layer,viewer,now,fadeMs=LABEL_FADE_MS,enabled=true,meshes=true,slice=null) {
    const time=viewer.clock.currentTime;
    // The camera does not move while a pass runs.
    const pass={flat:viewer.scene.mode===this.C.SceneMode.SCENE2D,eye:undefined,height:this.ground.read(viewer)};
    // What the network's light takes the place of from high up (route_light.js) goes as that comes.
    this.updateOverview(layer,viewer);
    const light=layer.overview??0;
    const bounded=this.travel.advance(viewer,pass.flat),generation=this.travel.generation;
    const step=slice?.count>1?slice.count:1,offset=step>1?slice.index:0;
    let ordinal=-1;
    for(const e of layer.owned){
      if(step>1&&(++ordinal)%step!==offset)continue;
      // What the entity is drawn from, kept while Cesium reports no change to
      // it; read in full on every pass for an object that cannot report one.
      const inputs=entityInputs(this.inputs,e);
      if(inputs?.changed){inputs.changed=false;inputs.kept=undefined;}
      let kept=inputs?.kept;
      if(!kept){
        const positions=e.polyline?.positions,position=e.position;
        kept={constant:Boolean(inputs)&&(positions===undefined||constantProperty(positions))&&(position===undefined||constantProperty(position)),
          positions:undefined,position:undefined,graphics:[]};
        if(kept.constant){kept.positions=read(positions,time);kept.position=read(position,time);}
        for(const g of [e.point,e.polyline,e.cylinder]){
          if(!g)continue;
          const constantRange=kept.constant&&(g.distanceDisplayCondition===undefined||constantProperty(g.distanceDisplayCondition));
          kept.graphics.push({g,range:constantRange?read(g.distanceDisplayCondition,time)??WHOLE_RANGE:undefined,constantRange,
            tinted:undefined,distance:0,at:0,generation:-1,state:null});
        }
        if(inputs)inputs.kept=kept;
      }
      let position,located=false;
      for(const item of kept.graphics){
        const g=item.g,range=item.constantRange?item.range:read(g.distanceDisplayCondition,time)??WHOLE_RANGE;
        const reach=g===e.point?POINT_REACH:1;
        // Out of its range and already at nothing (see InfrastructureLabelFade):
        // its colours were brought to nothing and nothing on it has changed since.
        if(bounded&&item.generation===generation&&item.state.visible===false&&
          this.travel.outside(item.distance,item.at,range.near,reachFor(range.far,pass.height)*reach)){
          if(g===e.polyline&&e.aerodtCased!==undefined)layer.casings?.setStrong(e.aerodtCased,false);
          continue;
        }
        if(!located){
          located=true;
          position=kept.constant?kept.position??this.nearest(kept.positions,viewer):read(e.position,time)??this.nearest(read(e.polyline?.positions,time),viewer);
        }
        const alpha=this.alphaIn(pass,g,position,range,viewer,now,enabled&&layer.visible&&e.show!==false,fadeMs,
          e.aerodtPreserveFade&&!e.aerodtRouteGeometryFadeConsumed&&!this.ignorePreservedGeometry,reach)*
          (light?1-light*(1-(layer.far?.get(e)??1)):1);
        // Colours already brought to this strength, with nothing on the entity
        // changed since, would be read and left as they are.
        if(item.tinted!==alpha){
          this.tint(g,'color',alpha,time);this.tint(g,'outlineColor',alpha,time);
          if(g.material?.color)this.tint(g.material,'color',alpha,time,g!==e.point);
          if(inputs)item.tinted=alpha;
        }
        // A line's casing is opaque: it is drawn only while the line is whole (link_casing.js).
        if(g===e.polyline&&e.aerodtCased!==undefined)layer.casings?.setStrong(e.aerodtCased,alpha>=.999);
        item.generation=-1;
        if(bounded&&kept.constant&&item.constantRange&&alpha===0&&item.tinted===0){
          const state=this.states.get(g);
          if(!state.visible){item.distance=this.measured;item.at=this.travel.length;item.generation=generation;item.state=state;}
        }
      }
      e.aerodtRouteGeometryFadeConsumed=true;
    }
    if(layer.setLabelDetail&&offset===0){
      const flat=viewer.scene.mode===this.C.SceneMode.SCENE2D,eye=viewer.camera.positionWC;
      layer.setLabelDetail(reachFor(NAME_REACH.full,this.ground.read(viewer))*DETAIL_SHARE,
        position=>flat?viewer.camera.positionCartographic.height:this.C.Cartesian3.distance(eye,position));
    }
    if(meshes)this.updateMeshes(layer,viewer,now,fadeMs,enabled);
    // After a restart a spread pass keeps ignoring the refresh hint until every
    // slice has been taken once (see InfrastructureLabelFade).
    if(step===1)this.ignorePreservedGeometry=false;
    else if(this.ignorePreservedGeometry){
      (this.restartSlices??=new Set()).add(offset);
      if(this.restartSlices.size>=step){this.ignorePreservedGeometry=false;this.restartSlices=null;}
    }
  }
  // How high the camera stands over the ground, or how wide the flat map is, and how much of the network is light there.
  updateOverview(layer,viewer) {
    if(!layer.setOverview)return false;
    const {frustum}=viewer.camera??{},flat=viewer.scene.mode===this.C.SceneMode.SCENE2D;
    const height=flat?frustum.right-frustum.left:this.ground.read(viewer);
    return layer.setOverview(height,overviewShare(height));
  }
  // The columns over the FATOs are one primitive of their own (fato_columns.js): they
  // arrive with the rest of the network, and how far along the ground they are drawn
  // is kept in step with the camera's height as the corridors' is.
  updateColumns(layer,viewer,now,fadeMs=LABEL_FADE_MS,enabled=true) {
    const columns=layer?.columns;
    if(!columns?.primitive)return;
    columns.setReach(reachFor(260000,this.ground.read(viewer)));
    columns.setStrength(this.alpha(columns,undefined,{near:0,far:Infinity},viewer,now,enabled&&layer.visible,fadeMs,false)*(1-(layer.overview??0)));
  }
  updateMeshes(layer,viewer,now,fadeMs=LABEL_FADE_MS,enabled=true) {
    if(layer)this.updateOverview(layer,viewer);
    this.updateColumns(layer,viewer,now,fadeMs,enabled);
    if(!layer?.primitive?.ready)return;
    // Flush a real hide once so re-entry starts at zero. An unchanged hidden
    // primitive has no distance-dependent colours to read on camera motion.
    const {primitive,fillRevision}=layer;
    let hidden=layer.visible===false&&primitive.show===false&&Number.isFinite(fillRevision);
    if(hidden&&this.hiddenMeshes.get(primitive)===fillRevision)return;
    if(!hidden)this.hiddenMeshes.delete(primitive);
    // How far along itself a corridor is drawn, kept in step with the camera's height.
    layer.setCorridorReach?.(reachFor(260000,this.ground.read(viewer)));
    const pass={flat:viewer.scene.mode===this.C.SceneMode.SCENE2D,eye:undefined,height:undefined};
    const bounded=this.travel.advance(viewer,pass.flat),generation=this.travel.generation,visible=enabled&&layer.visible;
    // The shortest remaining distance to any fade band is also a safe
    // bound for the entire unchanged group, even on a curved camera path.
    const group=this.wholeGroups.get(primitive),meshes=layer.fadeMeshes;
    if(group&&bounded&&visible&&group.generation===generation&&now>=group.time&&
        group.revision===layer.revision&&group.fill===fillRevision&&group.meshes===meshes&&
        group.count===meshes.length&&this.travel.length<=group.until)return;
    if(group)this.wholeGroups.delete(primitive);
    let until=Infinity;
    for(const item of layer.fadeMeshes??[]){
      // A mesh brought whole, whose fade has finished and which the camera
      // cannot yet have left the whole part of its range: nothing to read.
      const kept=this.meshInputs.get(item);
      if(kept?.primitive===layer.primitive&&bounded&&visible&&kept.generation===generation){
        if(!kept.gone&&(now-kept.start)/Math.max(1,kept.duration)>=1&&kept.distance+(this.travel.length-kept.at)<=MESH_WHOLE_WITHIN){
          until=Math.min(until,kept.at+MESH_WHOLE_WITHIN-kept.distance);
          continue;
        }
        // The same for one out of its range and brought to nothing. The network of another city kept the whole pass
        // awake over this one: 731 meshes looked at in every frame, still or not.
        if(kept.gone&&kept.fill===fillRevision&&this.travel.outside(kept.distance,kept.at,WHOLE_RANGE.near,WHOLE_RANGE.far)){
          until=Math.min(until,kept.at+kept.distance-WHOLE_RANGE.far-TRAVEL_MARGIN_M);
          continue;
        }
      }
      until=-Infinity;
      let alpha;
      // Whole last time: the fade decides first whether there is anything to do.
      if(kept?.primitive===layer.primitive&&!kept.gone){
        alpha=this.alphaIn(pass,item,item.position,WHOLE_RANGE,viewer,now,visible,fadeMs,item.preserveFade&&!this.ignorePreservedMeshes);
        item.preserveFade=false;
        if(alpha===1){this.keepMesh(layer,item,bounded,generation);continue;}
      }
      const attributes=layer.primitive.getGeometryInstanceAttributes(item.id);
      if(!attributes?.color){hidden=false;continue;}
      const current=attributes.color;
      if(!item.base || (item.applied&&differs(current,item.applied)))item.base=Uint8Array.from(current);
      if(alpha===undefined){
        alpha=this.alphaIn(pass,item,item.position,WHOLE_RANGE,viewer,now,visible,fadeMs,item.preserveFade&&!this.ignorePreservedMeshes);
        item.preserveFade=false;
      }
      const opacity=Math.round(item.base[3]*alpha);
      if(current[0]!==item.base[0]||current[1]!==item.base[1]||current[2]!==item.base[2]||current[3]!==opacity){
        const next=Uint8Array.from(item.base);next[3]=opacity;
        attributes.color=next;item.applied=next;
      }else if(!item.applied||differs(current,item.applied))item.applied=Uint8Array.from(current);
      // Whole now means the colour on the GPU is the full-strength one. Until
      // the fade changes it, a pass would only read it and (after a restyle)
      // take it as the new full strength, which is what the next pass that
      // has something to write does first anyway.
      if(alpha===1)this.keepMesh(layer,item,bounded,generation);
      else if(bounded&&visible&&this.measured>WHOLE_RANGE.far&&Number.isFinite(fillRevision))
        this.meshInputs.set(item,{primitive:layer.primitive,generation,gone:true,fill:fillRevision,distance:this.measured,at:this.travel.length});
      else this.meshInputs.delete(item);
    }
    if(Number.isFinite(until)&&Number.isFinite(layer.revision)&&Number.isFinite(fillRevision)){
      this.wholeGroups.set(primitive,{generation,revision:layer.revision,fill:fillRevision,meshes,
        count:meshes.length,until,time:now});
    }
    if(hidden)this.hiddenMeshes.set(primitive,fillRevision);
    this.ignorePreservedMeshes=false;
  }
  keepMesh(layer,item,bounded,generation){
    const state=this.states.get(item);
    this.meshInputs.set(item,{primitive:layer.primitive,generation:bounded?generation:-1,start:state.start,duration:state.duration,
      distance:this.measured,at:this.travel.length});
  }
}
