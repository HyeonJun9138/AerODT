// The distance ramp clips the edge of the city. It cannot hide a block that
// finishes streaming inside that edge. Apply a short, independent ramp only
// on first display, before opaque coverage (or the user's translucent pass).
// Do not turn thousands of buildings into sorted transparent draw calls.
//
// In Cesium 1.143 CustomShaderPipelineStage copies the uniform map to the
// draw command of each primitive. Override *only* that copy, including the
// depth-only back faces of skip-LOD. Never edit the shared shader or replace
// materials. Versions or contents without these copies draw normally.
const KEY='u_buildingAltitudeFade';
const NEAR=340;
const COMPLETE={done:true};
function adjust(map,shared,phase,release){
  if(!map||map===shared||typeof map[KEY]!=='function')return;
  if(release){
    if(map[KEY]===phase.read)map[KEY]=phase.base;
  }else if(map[KEY]===phase.base)map[KEY]=phase.read;
}
function bind(content,shared,phase,release){
  const nodes=content._model?.sceneGraph?._runtimeNodes;
  if(!Array.isArray(nodes))return;
  for(const node of nodes){
    if(!node?.runtimePrimitives)continue;
    for(const prim of node.runtimePrimitives){
      const draw=prim.drawCommand;
      if(!draw)continue;
      adjust(draw.command?.uniformMap,shared,phase,release);
      const copies=draw._derivedCommands;
      if(copies)for(const x of copies)adjust(x.command?.uniformMap,shared,phase,release);
    }
  }
}
// A finer mesh of the same ground that was drawn a moment ago.
function seenBelow(tile,now,drawn){
  for(const child of tile.children??[]){
    const seen=drawn.get(child),recent=seen&&now-seen.at<=950?seen:seenBelow(child,now,drawn);
    if(recent)return recent;
  }
  return null;
}
// `over`: the fade a photo shares with its block over a stand-in. `standing`: this is that stand-in, which must not
// wait with the photos that came in the same frame (city_arrival.js).
function firstExposure(tile,now,drawn,coarser,over,standing,stands){
  // A visible child can hand coverage back to its own coarser mesh. Never
  // treat that as proof that the parent was drawn: skip-LOD can leave a
  // neighbouring bridge span entirely empty until its first fine mesh.
  let prior=drawn.get(tile);
  if((!prior||now-prior.at>950)&&!standing){
    // `coarser` knows the last of them that came in. It may be gone while an older one is still in the picture.
    prior=coarser.get(tile);
    if(!prior||now-prior.at>950)prior=seenBelow(tile,now,drawn);
  }
  if(!prior||now-prior.at>950){
    for(let parent=tile.parent;parent&&!(over&&stands.records.has(parent));parent=parent.parent){
      prior=drawn.get(parent);
      if(prior&&now-prior.at<=950)break;
    }
  }
  // Over a stand-in a photo fades in, but not where it takes the place of another one: that would be a blink of grey.
  let family=prior&&now-prior.at<=950&&!(over&&prior.family.start===Infinity)?prior.family:over??null;
  if(!family){
    const distance=tile._distanceToCamera;
    const duration=distance>NEAR?Math.min(680,Math.max(320,140+(distance-NEAR)*.29)):0;
    family={start:now,duration};
  }
  // Share the fade only. Each level keeps the time it was actually visible.
  const sighting={at:now,family};
  drawn.set(tile,sighting);
  for(let parent=tile.parent;parent;parent=parent.parent){
    if(parent.hasRenderableContent||parent.content?._model)coarser.set(parent,sighting);
  }
  return sighting;
}
// tileVisible runs synchronously for every tile of a traversal. Use one
// timestamp for the whole pass so neighbouring tiles start fading together.
// Without Cesium's traversal counter every callback reads the clock as usual. A picture that
// draws the blocks of the walk before (city_turns.js) has a time of its own.
export function tileVisibilityClock(tileset,clock=()=>performance.now()){
  let pass,at,kept;
  return ()=>{
    const frame=tileset._updatedVisibilityFrame;
    if(frame!==pass||kept!==tileset.aerodtKept||!Number.isFinite(frame)){pass=frame;kept=tileset.aerodtKept;at=clock();}
    return at;
  };
}
export function beginBuildingArrivals(C,tileset,enabled,time){
  if(!/^1\.143(?:\.0)?$/.test(C?.VERSION)||!tileset.tileVisible?.addEventListener)return;
  const clock=tileVisibilityClock(tileset,time);
  const arrivals=new WeakMap(),drawn=new WeakMap(),coarser=new WeakMap();
  return tileset.tileVisible.addEventListener(tile=>{
    const content=tile.content;
    if(!content)return;
    let phase=arrivals.get(content);
    const stands=tileset.aerodtArrival?.records.size?tileset.aerodtArrival:null,shared=tileset.customShader?.uniformMap;
    // A stand-in whose photos are in goes out by the same screen door they came in by (city_arrival.js).
    const left=enabled()?stands?.leaving(tile,clock()):undefined;
    if(left!==undefined&&content._model&&typeof shared?.[KEY]==='function'){
      if(!phase?.out||phase.base!==shared[KEY]){
        if(phase&&phase!==COMPLETE)bind(content,shared,phase,true);
        const out=phase={out:true,base:shared[KEY],fraction:1};
        phase.read=()=>out.base()*out.fraction;
        arrivals.set(content,phase);
      }
      phase.fraction=left;
      drawn.delete(tile);
      bind(content,shared,phase,false);
      return;
    }
    if(phase?.out){bind(content,shared,phase,true);phase=COMPLETE;arrivals.set(content,phase);}
    if(phase===COMPLETE){
      const f=drawn.get(tile);
      if(f)f.at=clock();
      stands?.drawn(tile,clock(),true);
      return;
    }
    if(!phase){
      if(!content._model||typeof shared?.[KEY]!=='function'){
        arrivals.set(content,COMPLETE);
        return;
      }
      const now=clock(),over=enabled()?stands?.begin(tile,now):undefined;
      const sighting=firstExposure(tile,now,drawn,coarser,over,stands?.records.has(tile),stands),{family}=sighting;
      if(!enabled()||!family.duration||now-family.start>=family.duration){
        family.duration=0;
        arrivals.set(content,COMPLETE);
        return;
      }
      phase={sighting,base:shared[KEY],fraction:0,over:Boolean(over)};
      phase.read=()=>phase.base()*phase.fraction;
      arrivals.set(content,phase);
    }
    const f=phase.sighting.family,now=phase.sighting.at=clock();
    // Over a stand-in it waits for the rest of its block, and fades in however near: nothing is missing meanwhile.
    if(phase.over)stands?.drawn(tile,now,f.start!==Infinity);
    const t=f.duration>0?Math.max(0,(now-f.start)/f.duration):1;
    const done=t>=1||!enabled()||!(tile._distanceToCamera>NEAR||phase.over)||shared?.[KEY]!==phase.base;
    phase.fraction=done?1:t*t*(3-2*t);
    bind(content,shared,phase,done);
    if(done){f.duration=0;arrivals.set(content,COMPLETE);}
  });
}
