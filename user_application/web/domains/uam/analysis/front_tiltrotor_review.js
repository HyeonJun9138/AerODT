import {RotorObservationPose} from '/visualization/rotor_observation_pose.js';
import {paceWidget} from '/visualization/frame_pace.js';
const C=globalThis.Cesium,$=id=>document.getElementById(id);
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
const data=await fetch('/review.json').then(r=>r.json());
const frames=data.frames,origin=C.Cartesian3.fromDegrees(0,0,0),rad=Math.PI/180;
const frontOnly=frames[0].actuators?.airframe==='vtol-front-tiltrotor';
const assetRoot=frontOnly?'/kp2a/':'/airtaxi/';
const asset=await fetch(assetRoot+'asset.json').then(r=>r.json());
const visual=asset.flight_visual??asset;
const vehicleName=frontOnly?'전방 2로터 틸트':'일반 4로터 틸트';
const exportName=frontOnly?'Front tiltrotor':'Conventional quad tiltrotor';
$('vehicle-title').textContent=`AeroDT ${vehicleName}`;
$('vehicle-details').textContent=`${(frames[0].actuators?.mass_kg??1600).toLocaleString()} kg, FastPhysics / SimpleFlight, 실제 native 로그 재생`;
$('topology').textContent=frontOnly?'뒤 로터 수직 유지, 각 로터 실측 각도 / 회전수':'네 로터 실제 틸트, 자동 / 수동 공통 기체';
document.title=`AeroDT ${vehicleName} 비행`;
const widget=new C.CesiumWidget($('scene'),{globe:false,skyBox:false,skyAtmosphere:false,baseLayer:false,scene3DOnly:true,
  shouldAnimate:false,creditContainer:$('credits'),contextOptions:{webgl:{preserveDrawingBuffer:true}}});
paceWidget(widget);
const scene=widget.scene;scene.backgroundColor=C.Color.WHITE;scene.screenSpaceCameraController.enableInputs=false;
scene.light=new C.DirectionalLight({direction:new C.Cartesian3(-1,-.6,-.8),intensity:2.5});
const model=await C.Model.fromGltfAsync({url:assetRoot+(visual.path??visual.model.path),modelMatrix:C.Transforms.eastNorthUpToFixedFrame(origin),
  imageBasedLighting:new C.ImageBasedLighting({imageBasedLightingFactor:new C.Cartesian2(1,0)})});
scene.primitives.add(model);
if(!model.ready)await new Promise((resolve,reject)=>{model.readyEvent.addEventListener(resolve);model.errorEvent.addEventListener(reject);});
const rig=new RotorObservationPose(C,visual.rotors);rig.attach(model);
scene.camera.lookAt(origin,new C.HeadingPitchRange(2.25,-.30,16));
let index=0,time=0,playing=false,recording=false,last=performance.now(),label='hover',stopped=false,lastPaint=-1,videoRecorder=null;
const maximum=frames.at(-1).state[0];$('time').max=maximum;$('run').textContent=data.run_id;
const waypoints=data.mission?.waypoints??[],track=$('track');
$('route-name').textContent=data.mission?.from_port?`${data.mission.from_port} → ${data.mission.to_port} (저장 항로)`
  :frames.some(f=>f.hold_target)?'고정 대기점 체공과 복귀 시험'
  :data.mission?.control?'수동 조종: 천이, 순항, 복귀, 착륙':'5 km 천이와 복귀 시험';
const positions=[[0,0],...waypoints.map(p=>[p[1],p[0]]),...frames.map(f=>[f.state[2],f.state[1]])];
const east=positions.map(p=>p[0]),north=positions.map(p=>p[1]);
const west=Math.min(...east),south=Math.min(...north),spanE=Math.max(1,Math.max(...east)-west),spanN=Math.max(1,Math.max(...north)-south);
const trackScale=Math.min(420/spanE,210/spanN),offsetE=(480-spanE*trackScale)/2,offsetN=(280-spanN*trackScale)/2;
function trackPoint(p){return [offsetE+(p[0]-west)*trackScale,280-offsetN-(p[1]-south)*trackScale];}
function drawTrack(){
  const ctx=track.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,480,280);
  const draw=(points,color,width)=>{ctx.beginPath();points.forEach((p,i)=>{const [x,y]=trackPoint(p);i?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();};
  draw([[0,0],...waypoints.map(p=>[p[1],p[0]])],'#a4b1ba',3);
  draw(frames.slice(0,index+1).map(f=>[f.state[2],f.state[1]]),'#137bb3',2);
  const [x,y]=trackPoint([selected().state[2],selected().state[1]]);
  ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fillStyle='#152f42';ctx.fill();
  ctx.font='14px Segoe UI';ctx.fillText('N ↑',12,20);ctx.fillText('계획 / 실제 물리 궤적',180,266);
}
function selected(){return frames[index];}
function seek(value){time=Math.max(0,Math.min(maximum,value));while(index+1<frames.length&&frames[index+1].state[0]<=time)index++;while(index>0&&frames[index].state[0]>time)index--;paint(0);}
function paint(dt){
  const f=selected(),s=f.state;
  model.modelMatrix=C.Transforms.headingPitchRollToFixedFrame(origin,new C.HeadingPitchRoll((s[7]-90)*rad,s[8]*rad,s[9]*rad));
  const next=frames[index+1],interval=next?next.state[0]-s[0]:0;
  rig.advance(reducedMotion&&!playing?0:dt,0,0,!s[13],f.actuators,next?.actuators,interval>0?(time-s[0])/interval:0);
  scene.requestRender();
  if(lastPaint===index)return;lastPaint=index;$('time').value=time;
  drawTrack();
  $('values').innerHTML=[['시각',`${s[0].toFixed(1)} s`],['고도',`${(-s[3]).toFixed(2)} m`],['속도',`${s[12].toFixed(2)} m/s`],
    ['Pitch',`${s[8].toFixed(2)}°`],['Roll',`${s[9].toFixed(2)}°`],['방위',`${s[7].toFixed(1)}°`],['경로점',`${s[14]+1}`]].map(([a,b])=>`<dt>${a}</dt><dd>${b}</dd>`).join('');
  $('rotors').textContent=Object.entries(f.actuators?.rotors??{}).map(([id,r])=>`${id.replace('Prop_','').replace('_actuator','')}  ${(r.tilt_actual_rad/rad).toFixed(1)}°, ${r.thrust_n.toFixed(0)} N, ${(r.speed_radps*60/(2*Math.PI)).toFixed(0)} rpm`).join('\n');
  scene.requestRender();
}
function exportFrame(){
  const canvas=$('export'),ctx=canvas.getContext('2d'),s=selected().state;
  ctx.fillStyle='#fff';ctx.fillRect(0,0,1280,720);ctx.drawImage(widget.canvas,0,62,930,610);
  ctx.fillStyle='#182b39';ctx.font='bold 26px Segoe UI';ctx.fillText(`AeroDT | ${exportName} | Native flight replay`,28,38);
  ctx.font='18px Segoe UI';ctx.fillText(`t ${s[0].toFixed(1)} s   altitude ${(-s[3]).toFixed(2)} m   speed ${s[12].toFixed(2)} m/s`,30,698);
  ctx.drawImage(track,940,70,330,193);ctx.font='16px Segoe UI';ctx.fillText($('route-name').textContent,950,292);
  ctx.fillText(`Pitch ${s[8].toFixed(2)}°  Roll ${s[9].toFixed(2)}°`,950,321);
  let y=360;ctx.font='16px Segoe UI';
  for(const [id,r] of Object.entries(selected().actuators?.rotors??{})){
    ctx.fillText(`${id.replace('Prop_','').replace('_actuator','')}  ${(r.tilt_actual_rad/rad).toFixed(1)} deg  ${r.thrust_n.toFixed(0)} N`,950,y);y+=44;
  }
  ctx.font='12px Segoe UI';ctx.fillText(data.run_id,950,620);ctx.fillText(`Replay ${$('speed').value}x | CesiumJS`,950,642);
  ctx.fillText(frontOnly?'KP2A':'ProjectAirSim AirTaxi (MIT)',950,662);return canvas;
}
async function save(blob,name){const response=await fetch('/artifact/'+name,{method:'POST',body:blob});if(!response.ok)throw Error(await response.text());$('status').textContent=`저장 완료: ${name}`;}
$('play').onclick=()=>{playing=!playing;$('play').textContent=playing?'일시정지':'재생';};
$('time').oninput=e=>{playing=false;seek(Number(e.target.value));};
for(const [id,find] of Object.entries({hover:()=>frames.find(f=>f.state[0]>20&&-f.state[3]>28&&f.state[12]<.05),middle:()=>frames.find(f=>f.state[10]>=44.5),cruise:()=>frames.find(f=>f.state[10]>=89&&f.state[12]>=39)}))
  $(id).onclick=()=>{playing=false;label=id;const f=find();if(f)seek(f.state[0]);};
$('capture').onclick=()=>exportFrame().toBlob(blob=>save(blob,label+'.png'),'image/png');
$('record').onclick=()=>{
  if(recording)return;seek(0);recording=true;playing=true;$('speed').disabled=true;$('record').disabled=true;$('status').textContent=`전체 비행 기록 중 (${$('speed').value}배속)`;
  const stream=exportFrame().captureStream(30),chunks=[];
  const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp9',videoBitsPerSecond:5000000});
  recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
  recorder.onstop=async()=>{stream.getTracks().forEach(t=>t.stop());await save(new Blob(chunks,{type:'video/webm'}),'flight.webm');recording=false;$('speed').disabled=false;$('record').disabled=false;};
  recorder.start();videoRecorder=recorder;
};
scene.postRender.addEventListener(()=>{if(recording){exportFrame();if(time>=maximum&&videoRecorder?.state==='recording'){playing=false;videoRecorder.stop();}}});
function frame(now){if(stopped)return;const dt=Math.min(.1,(now-last)/1000);last=now;if(!document.hidden){if(playing)seek(time+dt*Number($('speed').value));paint(dt);}requestAnimationFrame(frame);}
const observer=new ResizeObserver(()=>widget.resize());observer.observe($('scene'));
window.addEventListener('pagehide',()=>{stopped=true;observer.disconnect();if(videoRecorder?.state==='recording')videoRecorder.stop();rig.detach();widget.destroy();},{once:true});
seek(28);$('status').textContent=`모델 준비 완료, ${vehicleName}, ${rig.missing.length}개 부품 미연결`;requestAnimationFrame(frame);
