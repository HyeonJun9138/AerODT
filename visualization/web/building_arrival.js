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
function firstExposure(tile,now,drawn,coarser){
  // A visible child can hand coverage back to its own coarser mesh. Never
  // treat that as proof that the parent was drawn: skip-LOD can leave a
  // neighbouring bridge span entirely empty until its first fine mesh.
  let prior=drawn.get(tile);
  if(!prior||now-prior.at>950)prior=coarser.get(tile);
  if(!prior||now-prior.at>950){
    for(let parent=tile.parent;parent;parent=parent.parent){
      prior=drawn.get(parent);
      if(prior&&now-prior.at<=950)break;
    }
  }
  let family=prior&&now-prior.at<=950?prior.family:null;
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
// Without Cesium's traversal counter every callback reads the clock as usual.
export function tileVisibilityClock(tileset,clock=()=>performance.now()){
  let pass,at;
  return ()=>{
    const frame=tileset._updatedVisibilityFrame;
    if(frame!==pass||!Number.isFinite(frame)){pass=frame;at=clock();}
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
    if(phase===COMPLETE){
      const f=drawn.get(tile);
      if(f)f.at=clock();
      return;
    }
    const shared=tileset.customShader?.uniformMap;
    if(!phase){
      if(!content._model||typeof shared?.[KEY]!=='function'){
        arrivals.set(content,COMPLETE);
        return;
      }
      const now=clock(),sighting=firstExposure(tile,now,drawn,coarser),{family}=sighting;
      if(!enabled()||!family.duration||now-family.start>=family.duration){
        family.duration=0;
        arrivals.set(content,COMPLETE);
        return;
      }
      phase={sighting,base:shared[KEY],fraction:0};
      phase.read=()=>phase.base()*phase.fraction;
      arrivals.set(content,phase);
    }
    const f=phase.sighting.family,now=phase.sighting.at=clock();
    const t=f.duration>0?(now-f.start)/f.duration:1;
    const done=t>=1||!enabled()||!(tile._distanceToCamera>NEAR)||shared?.[KEY]!==phase.base;
    phase.fraction=done?1:t*t*(3-2*t);
    bind(content,shared,phase,done);
    if(done){f.duration=0;arrivals.set(content,COMPLETE);}
  });
}
