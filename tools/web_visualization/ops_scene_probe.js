// Loaded only in the isolated benchmark page. All timing is relative to this document.
async ({plan, states, pairs=false}) => {
  const {resolvePlan, readRun, sampleRun} = await import('/static/flight_plan.js');
  const g = aerodtDiagnostics.globe, v = g.viewer, s = v.scene, C = g.C;
  const now = () => performance.now(), next = () => new Promise(resolve => requestAnimationFrame(resolve));
  const wait = async ms => {const start = now(); while (now()-start < ms) await next();};
  const marks = bench.marks = {capture_start:bench.captureStart}, rows = bench.rows = [], clock = bench.clock = [];
  const draws = bench.draws = [], cpu = bench.cpu = [];
  let started = 0;
  s.preUpdate.addEventListener(()=>{started = now();});
  s.postRender.addEventListener(()=>{const t=now();draws.push(t);cpu.push(t-started);});
  if(pairs){
    const gl=s.context._gl, ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const work=bench.work=[], gpu=bench.gpu=[], backlog=[];
    bench.pairs=[];
    const add=(k,t,d)=>work.push([k,t,d]);
    for(const fn of ['texImage2D','texSubImage2D','compressedTexImage2D','bufferData','compileShader','linkProgram']){
      const raw=gl[fn];
      gl[fn]=function(...args){
        const t=now(), value=raw.apply(this,args), d=now()-t;
        if(d>=.1)add(fn,t,d);
        return value;
      };
    }
    new PerformanceObserver(list=>{for(const r of list.getEntries()){
      const group=/terrain|dem/i.test(r.name)?'terrain':/3dtiles|\.b3dm/i.test(r.name)?'3d':'other';
      add('wait-'+group,r.startTime,Math.max(0,r.responseStart-r.startTime));
      if(r.responseStart)add('transfer-'+group,r.responseStart,r.responseEnd-r.responseStart);
    }}).observe({type:'resource',buffered:true});
    if(ext){
      let query;
      s.preUpdate.addEventListener(()=>{
        if(gl.getParameter(ext.GPU_DISJOINT_EXT))for(const [q] of backlog.splice(0))gl.deleteQuery(q);
        while(backlog.length && gl.getQueryParameter(backlog[0][0],gl.QUERY_RESULT_AVAILABLE)){
          const [q,t]=backlog.shift();gpu.push([t,gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6]);gl.deleteQuery(q);
        }
        if(!query && backlog.length<24 && !gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY)){
          query=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
        }
      });
      s.postRender.addEventListener(()=>{
        if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);backlog.push([query,now()]);query=null;}
      });
    }
  }
  const look = style => g.setSceneLook({style,time:'noon',weather:'fair',quality:'medium'},'high');
  const pulse = () => {s.requestRender(); if (!bench.done) requestAnimationFrame(pulse);};
  pulse();
  const at = (k=0) => v.camera.setView({
    destination:C.Cartesian3.fromDegrees(127.0245+k*.001,37.5282-k*.003,470),
    orientation:{heading:C.Math.toRadians(155+48*Math.sin(k*Math.PI)),pitch:C.Math.toRadians(-7),roll:0}
  });
  const sample = async (name, duration=3000) => {
    const start=now();
    await wait(duration);
    const tile=g.vworld3d?.tileset;
    rows.push({name,start,end:now(),buildings:g.buildingsEnabled,photoTiles:tile?.statistics?.selected,
      activePhoto:tile?.show,clouds:g.sceneAtmosphere.active,ports:g.vertiportLayer.visible,
      aircraft:g.flightLayer?.model?.ready??false,feed:false});
  };
  g.setBuildingsEnabled(false);
  g.setUamDisplay({all:true,ports:false,routes:false});
  look('classic');
  const flight=await resolvePlan(plan,{groundHeights:pts=>g.groundHeights(pts),deckTop:id=>g.deckTopOf(id)});
  const samples=readRun(flight,states), first=samples.find(a=>a.stage==='takeoff');
  const target=()=>v.camera.lookAt(C.Cartesian3.fromDegrees(first.position.longitude,first.position.latitude,first.position.altitude_m),
    new C.HeadingPitchRange(C.Math.toRadians(222),C.Math.toRadians(-14),70));
  target();v.camera.lookAtTransform(C.Matrix4.IDENTITY);
  await wait(1500);
  await sample('map');
  marks.first_request=now();
  g.showFlightPlan(flight);
  g.moveFlight(first);
  while (!g.flightLayer.model?.ready || g.flightLayer.modelPartsPending) {
    if (now()-marks.first_request>45000) throw Error('aircraft did not load');
    await next();
  }
  await next();
  marks.first_frame=now();
  await sample('aircraft');
  g.setUamDisplay({ports:true});
  await wait(2000);
  await sample('facilities');
  g.setBuildingsEnabled(true);
  await wait(6500);
  await sample('photo');
  look('realistic');
  await wait(1200);
  await sample('clouds');
  bench.pair=async name=>{
    const moving=name!=='motion', atmosphere=g.sceneAtmosphere;
    const coverage=atmosphere.values.cloud.x;
    if(name==='clouds')atmosphere.values.cloud.x=0;
    g.setBuildingsEnabled(name!=='photo');
    g.setUamDisplay({ports:name!=='ports'});
    const from=first.time_s+8;
    g.releaseFlight();
    const poseAt=k=>{
      const pose=sampleRun(samples,from+k*48);
      if(moving||k===0)g.moveFlight(pose);
      const p=pose.position;
      v.camera.lookAt(C.Cartesian3.fromDegrees(p.longitude,p.latitude,p.altitude_m),
        new C.HeadingPitchRange(C.Math.toRadians(222+45*k),C.Math.toRadians(-14),70));
      v.camera.lookAtTransform(C.Matrix4.IDENTITY);
    };
    poseAt(0);
    await wait(1250);
    const start=now();
    do {await next();poseAt(Math.min(1,(now()-start)/4500));}while(now()-start<4500);
    await next();
    const row={name,start,end:now(),coverage:atmosphere.values.cloud.x,
      photo:g.buildingsEnabled,ports:g.vertiportLayer.visible,moving};
    if(name==='clouds')atmosphere.values.cloud.x=coverage;
    return row;
  };
  bench.replay=async speed=>{
    g.flyToFlight(first);
    g.followFlight(first,{reset:true});
    const last=samples.find(a=>a.stage==='gate_in'), begin=now();
    const follow=bench.follow={},world=new C.Cartesian3(),pixel=new C.Cartesian2();
    let pose=first;
    const stop=s.postRender.addEventListener(()=>{
      const row=follow[pose.stage]??={draws:0,visible:0};
      row.draws++;
      const {longitude,latitude,altitude_m}=pose.position;
      C.Cartesian3.fromDegrees(longitude,latitude,altitude_m,undefined,world);
      const p=C.SceneTransforms.worldToWindowCoordinates(s,world,pixel);
      if(g.flightLayer?.model?.ready && p && p.x>=0 && p.y>=0 &&
         p.x<s.canvas.clientWidth && p.y<s.canvas.clientHeight)row.visible++;
    });
    try {
      do {
        await next();
        const t=Math.min(last.time_s,first.time_s+speed*(now()-begin)/1000);
        pose=sampleRun(samples,t);
        marks[pose.stage]??=now();
        clock.push([now(),t]);
        g.moveFlight(pose);
        g.followFlight(pose);
      } while (pose.time_s < last.time_s);
    } finally {
      stop();
      g.releaseFlight();
    }
    at();
    await wait(500);
    g.flyToFlight(pose);
    await wait(650);
    marks.restore=now();
    return marks;
  };
  bench.sweep=async ()=>{
    g.releaseFlight();
    at();
    await wait(8100);
    marks.profile_start=now();
    await wait(2100);
    marks.move_start=now();
    do {
      await next();
      at(Math.min(1,(now()-marks.move_start)/8500));
    } while(now()-marks.move_start<8500);
    marks.move_end=now();
    await wait(5100);
    marks.profile_end=now();
    bench.done=true;
  };
}
