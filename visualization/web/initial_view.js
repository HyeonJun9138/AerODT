import {portsPending} from './vertiport_world.js';

// A tile in the draw list can still be waiting for a program. A coarser
// parent may already cover it. Neither count is a download percentage.
export function groundProgress(map) {
  const surface=map.viewer.scene.globe?._surface;
  const total=surface?._tilesToRender?.length??0;
  const queued=(surface?._tileLoadQueueHigh?.length??0)+(surface?._tileLoadQueueMedium?.length??0)+
    (surface?._tileLoadQueueLow?.length??0);
  const late=map.globeTileRetention?.late?.();
  if(!queued&&(!total||late===undefined))return;
  return {total,queued,ready:Math.max(0,total-(late??total)),
    covered:total>0&&map.globeTileRetention?.bare?.()===0};
}

// A parsed GLB may still be detached or compiling the rotor/tilt materials.
// A cabin rig whose file is still on the line is not waited for: its aircraft
// is drawn by the exterior until then. Once the file is here the exchange is
// moments away, and a view that opens before it would show it. A seat in
// reserve never replaces the exterior until someone actually takes it.
export function aircraftReady(item){
  return Boolean(item.model&&item.model.ready!==false&&!item.loading&&item.modelTexturesReady!==false&&
    !item.modelPartsPending&&item.modelAttached!==false&&!(item.upgrade&&!item.upgrade.reserve&&(item.upgrade.model||item.upgrade.exterior)));
}

// Only the models requested at this camera's LOD can delay the view.
// Hidden, distant, disabled and failed assets retain their normal fallbacks,
// and what is prepared for later (entity_scene.js warmAsset, prepareRigs) goes
// on behind the open map: nothing of it is in the picture.
export function pendingView(globe,{includeFleet=false,scenarioEntry=false,expectAircraft=false}={}){
  const entities=globe.entityScene,ports=globe.vertiportLayer;
  // Publishing and opening the clock can both finish before the first fleet
  // snapshot. A quiet map at the previous camera position is not yet ready.
  if(scenarioEntry){
    const destination=globe.destinationPreparation?.active;
    if(destination?.arrivedAt===null)return 'arriving';
    if(expectAircraft && entities?.layers?.uam?.visible){
      let received=false;
      for(const item of entities.items.values()){
        if(item.entity.source==='scenario'){received=true;break;}
      }
      if(!received)return 'awaiting';
    }
    // The destination also prepares nearby parked models outside the current
    // frustum. Its own readView does not opt into this outer entry check.
    if(destination)return 'preparing';
  }
  if(entities?.stats?.models||entities?.pendingModels){
    for(const item of entities.frameItems){
      if(item.lod==='model'&&!item.failed&&entities.assets.has(item.assetId)&&
         entities.layers[item.entity.kind]?.visible&&entities.layers[item.entity.kind].showModels!==false&&!aircraftReady(item))return 'preparing';
    }
  }
  if(ports?.visible!==false&&portsPending(ports))return 'facilities';
  const routes=globe.routeLayer;
  if(includeFleet&&routes&&routes.visible!==false){
    if(routes.pendingPlacement&&!routes.owned.length)return 'routes';
    if(routes.primitive?.ready===false&&!routes.previousPrimitive)return 'routes';
    if(routes.openingLabels)return 'routes';
  }
  // The lights of the land after dark, laid out beside the page for this height (night_roads.js).
  if(globe.sceneAtmosphere?.streets?.arriving)return 'lights';
  for(const layer of [globe.vworld3d,globe.buildings]){
    if(!layer?.enabled||!layer.near||layer.unavailable||layer.disposed||layer.lastStatus==='error')continue;
    if(layer.pending||layer.tileset?.show&&layer.tileset.tilesLoaded===false)return 'buildings';
  }
  if(globe.skyline?.pending||globe.skyline?.data||globe.skyline?.mesh?.ready===false)return 'buildings';
  return null;
}

const messages={arriving:'출발지로 이동 중',awaiting:'기체 배치 수신 중',preparing:'기체 모델 준비 중',facilities:'버티포트 시설 준비 중',buildings:'주변 건물 준비 중',routes:'항로 준비 중',lights:'야간 불빛 준비 중'};
// While a browser makes the programs of its first picture, or the computer is busy elsewhere, seconds pass between two
// pictures. The map is not silent then: such a gap counts for one second of the time limit, up to this much in all.
const GAP_MS=1000,EXCUSED_MS=150000;
// Initial camera only, using public Cesium events. No tile prefetch or physics.
// Provider attachment is not tile readiness. tilesLoaded can also be true after
// failed requests, so provider errors must be checked independently.
export function waitForInitialView({scene,read,onStatus=()=>{},signal,
  isCurrent=()=>true,follow=false,
  timeoutMs=30000,stableMs=500,now=()=>performance.now(),
  isVisible=()=>typeof document==='undefined' || !document.hidden,
  onVisibilityChange=fn=>{
    if(typeof document==='undefined')return ()=>{};
    document.addEventListener('visibilitychange',fn);
    return ()=>document.removeEventListener('visibilitychange',fn);
  },
  setTimer=setTimeout,clearTimer=clearTimeout}) {
  return new Promise((resolve,reject)=>{
    let removeFrame,removeError,removeCamera,removeVisibility,timer=null,settled=false,start=null,frames=0,lastMessage='';
    let countAt=0,lastTiles=0,lastGround='';
    let remaining=timeoutMs,deadlineStarted=now(),drawn=null,lost=0,excused=0;
    const finish=error=>{
      if(settled)return;settled=true;
      scene.aerodtWhole=false;
      removeFrame?.();removeError?.();removeCamera?.();removeVisibility?.();clearTimer(timer);signal?.removeEventListener('abort',cancel);
      error?reject(error instanceof Error?error:new Error(error)):resolve();
    };
    const cancel=()=>finish('초기 지도 준비 취소');
    if(signal?.aborted){cancel();return;}
    signal?.addEventListener('abort',cancel,{once:true});
    removeError=scene.renderError.addEventListener(()=>finish('지구 렌더링 실패, WebGL 상태 확인 후 다시 시도'));
    const reset=()=>{start=null;frames=0;scene.aerodtWhole=false;};
    const closeGap=()=>{if(drawn!==null&&now()-drawn>GAP_MS){lost+=now()-drawn-GAP_MS;drawn=now()-GAP_MS;}};
    if(!follow)removeCamera=scene.camera?.changed?.addEventListener(reset);
    removeFrame=scene.postRender.addEventListener(()=>{
      if(settled || !isVisible())return;
      closeGap();drawn=now();
      try{
        if(!isCurrent()){finish(new DOMException('Scene replaced','AbortError'));return;}
        const state=read();
        if(state.imagery==='error'){finish('지도 영상 수신 실패, 네트워크 확인 후 다시 시도');return;}
        if(state.terrain==='error' || state.terrain==='unavailable'){
          finish(state.terrain==='unavailable'?'지형 인증 설정 필요, 설정 후 다시 시도':'지형 데이터 수신 실패, 연결 확인 후 다시 시도');return;
        }
        const ready=state.imagery==='ready' && state.terrain==='ready' && state.tilesLoaded && !state.pending;
        const message=state.imagery!=='ready'?'지도 영상 수신 중':state.terrain!=='ready'?'지형 데이터 준비 중':
          messages[state.pending]??(!state.tilesLoaded?'현재 시야의 지도와 지형 타일 수신 중':'지도 화면 안정화 확인 중');
        const ground=state.ground;
        const counts=ground&&!state.pending ? [ground.total,ground.ready,ground.queued,ground.covered].join('/') : '';
        if(message!==lastMessage||(state.tiles>lastTiles||counts!==lastGround)&&now()>=countAt){
          lastGround=counts;
          lastMessage=message;lastTiles=state.tiles??0;countAt=now()+600;
          onStatus(message,state);
        }
        if(settled)return;
        if(!ready)reset();
        else {
          if(start===null)start=now();
          // Behind a cover only some pictures are drawn in full (covered_pictures.js). The last ones all are, and only they count.
          scene.aerodtWhole=true;
          if(!scene.aerodtSpare)frames++;
          if(frames>=3 && now()-start>=stableMs){finish();return;}
        }
        // Cached tiles may not request another frame. Keep drawing until the
        // stable window has been observed, even with requestRenderMode enabled.
        scene.requestRender();
      }catch(error){finish(error);}
    });
    const schedule=()=>{
      deadlineStarted=now();
      timer=setTimer(()=>{
        closeGap();
        const more=Math.min(lost,EXCUSED_MS-excused);
        if(more>0){lost=0;excused+=more;remaining=more;schedule();return;}
        finish(Object.assign(new Error('초기 지도 준비 시간 초과, 지도 또는 지형 수신 상태 확인 후 다시 시도'),{name:'TimeoutError'}));
      },Math.max(0,remaining));
    };
    removeVisibility=onVisibilityChange(()=>{
      if(settled)return;
      reset();drawn=null;
      if(timer!==null){remaining-=Math.max(0,now()-deadlineStarted);clearTimer(timer);timer=null;}
      if(isVisible()){schedule();scene.requestRender();}
    });
    if(isVisible())schedule();
    scene.requestRender();
  });
}
