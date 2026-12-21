import {endpointPositions} from '../route_studio/network_model.js';
import {zoomControls} from '../studio_kit.js';

export function operatingArea(network,flights=[]){
  const locations=endpointPositions(network);
  for(const port of network.vertiports)locations.set(port.id,port);
  const used=new Set();
  for(const flight of flights){
    if(!flight.aircraft_id)continue;
    used.add(flight.origin);
    used.add(flight.destination);
    for(const node of flight.nodes??[])used.add(node);
  }
  const nodes=Array.from(used,id=>locations.get(id)).filter(Boolean);
  return nodes.length?{vertiports:[],nodes}:network;
}

let replayEpoch=0;

export function displayEntity(C,craft,time){
  const {latitude,longitude,altitude_m:altitude=0}=craft;
  const position=C.Cartesian3.fromDegrees(longitude,latitude,altitude);
  const heading=craft.heading_deg??craft.heading??0;
  const yaw=C.Math.toRadians(heading);
  const speed=craft.speed_mps??0;
  const [north,east,down]=craft.velocity_ned_mps??[speed*Math.cos(yaw),speed*Math.sin(yaw),-(craft.climb_mps??0)];
  const velocity=C.Matrix4.multiplyByPointAsVector(C.Transforms.eastNorthUpToFixedFrame(position),
    new C.Cartesian3(east,north,-down),new C.Cartesian3());
  return {
    ...craft,
    entity_id:'integrated:'+craft.id,
    name:craft.flight_id?craft.id+' · '+craft.flight_id:craft.id,
    kind:'uam',source:'scenario',provenance:'simulation',
    state_time:time,observation_time:time,
    position_ecef_m:[position.x,position.y,position.z],
    velocity_ecef_mps:[velocity.x,velocity.y,velocity.z],
    latitude_deg:latitude,longitude_deg:longitude,altitude_m:altitude,
    heading_deg:heading,orientation_source:craft.airborne?'attitude':'ground_track',
    flight_phase:craft.phase,visual_asset_id:craft.asset_id,
  };
}

export function demandConnections(rows){
  const connections=new Map();
  for(const row of rows??[]){
    const [from,to]=[row.origin,row.destination].sort();
    for(const [kept,count] of [[true,row.reachable],[false,row.requested-row.reachable]]){
      if(!count)continue;
      const key=JSON.stringify([from,to,kept]);
      const pair=connections.get(key)??{key,from,to,kept,count:0};
      pair.count+=count;connections.set(key,pair);
    }
  }
  const max=Math.max(1,...Array.from(connections.values(),pair=>pair.count));
  return Array.from(connections.values(),pair=>({...pair,volume:pair.count/max}));
}

export class IntegratedMap{
  constructor({studio,host,mountGlobe}){
    const {document,window}=studio,h=studio.h.bind(studio);
    Object.assign(this,{host,mountGlobe});
    this.points=[];this.connections=[];this.flight=null;
    this.message=h('p',{class:'vio-map-status',role:'status'});
    this.caption=h('div',{class:'vio-map-caption'});
    this.captionName=h('strong',{});
    this.captionText=h('span',{});
    this.legend=h('span',{class:'vio-map-legend'});
    this.caption.append(this.captionName,this.captionText,this.legend);
    this.credits=h('div',{class:'vio-map-credits'});
    this.toolbar=h('div',{class:'vio-map-views',role:'group','aria-label':'3D 지도 시점'},
      studio.button('운항 영역',{icon:'fit',title:'운항 영역 맞춤',onclick:()=>this.fit()}),
      studio.button('지구 전체',{icon:'globe',onclick:()=>this.lease?.earth()}));
    this.zoom=zoomControls(document,this);
    host.append(this.caption,this.toolbar,this.zoom,this.credits,this.message);
    this.observer=window.ResizeObserver?new window.ResizeObserver(()=>this.resize()):null;
    this.observer?.observe(host);
    this.epoch=--replayEpoch;
    this.sequence=0;
  }

  activate(){
    if(this.lease)return;
    try{
      this.lease=this.mountGlobe(this.host,this.credits);
      this.toolbar.hidden=this.zoom.hidden=false;
      this.resize();
      this.paintAircraft();
      void this.loadScene();
    }catch(error){
      this.deactivate();
      this.message.textContent=error.message;
    }
  }

  showScene(source,usePlannedArea=false){
    const changed=this.source!==source;
    this.source=source;
    if(source){
      const area=operatingArea(source.network,usePlannedArea?source.flights:undefined);
      this.points=[...area.vertiports,...area.nodes];
      this.captionName.textContent=source.region_name||source.network.name;
      this.captionText.textContent='버티포트 '+source.network.vertiports.length+'곳, 항로 연결 '+source.network.links.length+'개';
    }
    if(changed)void this.loadScene();
    else if(usePlannedArea)this.fit();
  }

  async loadScene(){
    const lease=this.lease,scene=this.source?.scene;
    if(!lease||!scene)return;
    this.surfaceLoad?.abort();
    const abort=this.surfaceLoad=new AbortController();
    const {globe}=lease;
    this.layersReady=false;this.clearOverlays();
    this.message.textContent='운항 지역 지도를 불러오는 중…';
    if(!globe.is2D())this.fit();
    try{
      await lease.ready;
      if(abort.signal.aborted)return;
      if(globe.is2D())return;
      this.fit();
      globe.setUamDisplay({ports:true,routes:true});
      const surface=globe.waitForInitialView({signal:abort.signal,timeoutMs:10000}).catch(()=>{});
      const ports=globe.showVertiports(scene.vertiports);
      await Promise.all([ports,globe.showRoutes(scene.network)]);
      if(abort.signal.aborted)return;
      this.layersReady=true;this.paintOverlays();
      if(this.flight)this.fitFlight();
      await surface;
      if(!abort.signal.aborted)this.message.textContent='';
    }catch(error){
      if(!abort.signal.aborted)this.message.textContent='운항 시설과 항로 표시 실패: '+error.message;
    }
  }

  markLoading(label){
    this.surfaceLoad?.abort();
    this.clearOverlays();this.layersReady=false;
    this.source=null;this.points=[];
    this.lease?.globe.setUamDisplay({ports:false,routes:false});
    this.captionName.textContent=label;
    this.captionText.textContent='';
    this.legend.textContent='';
    this.message.textContent='운항 환경을 불러오는 중…';
  }

  resize(){
    const globe=this.lease?.globe;
    if(!globe)return;
    globe.viewer.resize();
    globe.viewer.scene.requestRender();
  }

  fit(points=this.points){
    const globe=this.lease?.globe;
    if(!globe||!points.length||globe.is2D())return;
    const {C,viewer}=globe,camera=viewer.camera;
    const area=C.BoundingSphere.fromPoints(points.map(point=>C.Cartesian3.fromDegrees(point.longitude,point.latitude)));
    const aspect=this.host.clientWidth/Math.max(1,this.host.clientHeight);
    const distance=Math.max(2600,area.radius*2.65/Math.max(.32,Math.min(1,aspect)));
    globe.motion.cancel();
    globe.stopTracking();
    camera.cancelFlight();
    camera.lookAt(area.center,new C.HeadingPitchRange(0,C.Math.toRadians(-57),distance));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    viewer.scene.requestRender();
  }

  zoomBy(factor){this.lease?.globe.zoom(1/factor);}

  showOverlays({pairs=[],flight=null}={}){
    const firstDemand=!this.connections.length,newFlight=flight&&flight!==this.flight;
    this.connections=demandConnections(pairs);
    this.flight=flight;
    if(this.connections.length){
      this.legend.dataset.kind='demand';
      this.legend.textContent='수요 연결: 선이 굵을수록 요청 많음'+(this.connections.some(pair=>!pair.kept)?', 점선은 연결 없음':'');
    }else if(flight){
      this.legend.dataset.kind='plan';
      this.legend.textContent=flight.id+' 편성 항로';
    }else{
      delete this.legend.dataset.kind;
      this.legend.textContent='';
    }
    this.paintOverlays();
    if(newFlight&&this.layersReady)this.fitFlight();
    if(firstDemand&&this.connections.length&&this.source){
      const endpoints=new Set(this.connections.flatMap(pair=>[pair.from,pair.to]));
      this.fit(this.source.network.vertiports.filter(port=>endpoints.has(port.id)));
    }
  }

  fitFlight(){
    const area=operatingArea(this.source.network,[this.flight]);
    this.fit([...area.vertiports,...area.nodes]);
  }

  paintOverlays(){
    const globe=this.lease?.globe;
    if(!globe||!this.layersReady)return;
    this.clearTrace();
    globe.setDemandFocus(Boolean(this.connections.length||this.flight));
    globe.showDemandPairs(this.connections);
    if(this.flight)this.paintFlight(globe,this.flight);
    globe.viewer.scene.requestRender();
  }

  paintFlight(globe,flight){
    const {C,viewer,routeLayer}=globe;
    const nodes=(flight.nodes??[]).map(id=>{
      const alt='ops:layer:'+flight.level+':'+id;
      return routeLayer.placed.has(alt)?alt:id;
    });
    const trace=viewer.scene.primitives.add(new C.PolylineCollection());
    const material=C.Material.fromType('Color',{color:C.Color.fromCssColorString('#ffd37d')});
    this.trace=trace;
    for(let i=1;i<nodes.length;i++){
      const {from,to}=routeLayer.linkEndpoints({from:nodes[i-1],to:nodes[i]});
      if(!from||!to)continue;
      const at=place=>C.Cartesian3.fromDegrees(place.longitude,place.latitude,place.height+8);
      trace.add({id:'integrated-plan:'+flight.id,positions:[at(from),at(to)],width:6,material});
    }
  }

  clearTrace(){
    const viewer=this.lease?.globe.viewer;
    if(this.trace&&viewer&&!viewer.isDestroyed())viewer.scene.primitives.remove(this.trace);
    this.trace=null;
  }

  clearOverlays(){
    const globe=this.lease?.globe;
    this.clearTrace();
    if(globe&&!globe.viewer.isDestroyed()){
      globe.setDemandFocus(false);globe.showDemandPairs([]);
    }
  }

  setAircraft(aircraft,state){
    if(state.time_s<this.time)this.epoch=--replayEpoch;
    this.time=state.time_s;
    this.rate=state.status==='playing'?state.speed:0;
    this.aircraft=aircraft;
    this.paintAircraft();
  }

  clearAircraft(){
    this.aircraft=[];this.time=0;this.rate=0;this.epoch=--replayEpoch;
    this.paintAircraft();
  }

  paintAircraft(){
    const globe=this.lease?.globe;
    if(!globe)return;
    globe.replace({epoch:this.epoch,sequence:++this.sequence,state_time:this.time??0,clock_rate:this.rate??0,
      entities:(this.aircraft??[]).map(craft=>displayEntity(globe.C,craft,this.time))});
    globe.viewer.scene.requestRender();
  }

  deactivate(){
    this.clearOverlays();
    this.surfaceLoad?.abort();
    this.layersReady=false;
    const lease=this.lease;
    this.lease=null;
    lease?.release();
    this.toolbar.hidden=this.zoom.hidden=true;
  }

  destroy(){this.deactivate();this.observer?.disconnect();}
}
