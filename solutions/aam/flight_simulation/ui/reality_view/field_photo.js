import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {loadPhotographedMonument,loadSurveyedLibrary,loadSurveyedArts} from '/visualization/campus_photo_tiles.js';
import {registerLibraryPhotographs} from '/visualization/library_photo_projection.js';
import {sanghuhRoof} from '/visualization/sanghuh_envelope.js';
import {artsRoof,artsTrees,artsCoordinates} from '/visualization/konkuk_arts.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {readStoredTheme,resolveTheme} from '../../../../../platform/web/design_system/theme.js';
import {creditInFrame} from './companion_credits.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
joinWorkspace();

const el=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const en=(params.get('lang')??readHomeLanguage(localStorage))==='en';
const text=(ko,eng)=>en?eng:ko;
document.documentElement.lang=en?'en':'ko';
if(en)document.querySelectorAll('[data-en]').forEach(node=>{node.textContent=node.dataset.en;});
document.documentElement.dataset.theme=resolveTheme({stored:readStoredTheme(),prefersLight:matchMedia('(prefers-color-scheme:light)').matches});
const arts=params.get('site')==='arts';
const siteName=arts?text('예술문화관','Art & Design Building'):text('상허기념도서관','Sanghuh Memorial Library');
document.title=siteName+text(' 현장 사진과 3D',' field photographs and 3D');
document.querySelector('h1').textContent=siteName;
el('site-landmark').value=arts?'arts':'library';
el('site-landmark').onchange=()=>{
  const url=new URL(location.href);url.searchParams.set('site',el('site-landmark').value);
  url.searchParams.delete('focus');url.searchParams.delete('photo');location.assign(url);
};
if(arts){
  el('site-exposure').options[0].textContent=text('정면','Front');
  el('site-exposure').options[1].textContent=text('서쪽 사선','West oblique');
  el('site-monument').hidden=true;
  el('site-entrance').hidden=false;
  el('site-license').textContent=text('퍼블릭 도메인','Public domain');
  el('site-license').href='https://commons.wikimedia.org/wiki/File:Konkuk06.jpg#Licensing';
}
const base='/visual-assets/environment/urban_photography/';
const stage=el('site-stage'),canvas=el('site-model'),image=el('site-reference'),status=el('site-status');
const abort=new AbortController();
let views,selected,renderer,scene,camera,controls,observer,ready=false,orbit=false;
let site,campus,openingCampus,refresh;
const campusCamera=new T.PerspectiveCamera(),roof=arts?artsRoof:sanghuhRoof;
const launch=arts?roof.west:roof.west.map((value,i)=>(value+roof.east[i])/2);
const bearing=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),
  Math.atan2(roof.east[0]-roof.west[0],roof.east[1]-roof.west[1]));

function draw(){
  if(!ready)return;
  if(!orbit||!campus){renderer.render(scene,camera);return;}
  campusCamera.copy(camera,false);campusCamera.position.applyQuaternion(bearing);
  campusCamera.quaternion.premultiply(bearing);
  const {x,y,z}=campusCamera.position;
  campus.update(0,{north_m:-z,east_m:x,altitude_m:y,urban_actors:[]});
  renderer.render(campus.scene,campusCamera);
  clearTimeout(refresh);
  if(campus.photos.pending.size||campus.photos.queue.length)refresh=setTimeout(draw,110);
}

async function openOrbitCampus(){
  if(!site||openingCampus)return;
  openingCampus=true;
  try{
    const {CampusOpticalScene}=await import('/visualization/campus_optical_scene.js');
    const world=await CampusOpticalScene.create(site,{launch_ne_m:launch},'day');
    if(abort.signal.aborted){world.dispose();return;}
    campus=world;stage.dataset.context='campus';draw();
  }catch(error){if(!abort.signal.aborted)console.warn('Campus orbit photographs unavailable',error);}
}

function applyCamera(){
  if(!camera||!selected)return;
  const w=stage.clientWidth,h=stage.clientHeight;
  if(!w||!h)return;
  renderer.setSize(w,h,false);
  if(orbit){
    camera.aspect=w/h;camera.updateProjectionMatrix();
  }else{
    const v=selected,rows=v.world_to_camera.map(row=>new T.Vector3(...row));
    camera.position.fromArray(v.eye);
    camera.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(rows[0],rows[1].negate(),rows[2].negate()));
    const n=camera.near,f=v.focal,fy=v.fy??f,[cw,ch]=v.resolution,[cx,cy]=v.principal;
    // Preserve the measured off-axis principal point in the cropped 2011 photograph.
    camera.projectionMatrix.makePerspective(-cx*n/f,(cw-cx)*n/f,cy*n/fy,-(ch-cy)*n/fy,n,camera.far);
    camera.projectionMatrix.elements[4]=-2*(v.skew??0)/cw;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
  draw();
}
function setOrbit(next,focus='library'){
  orbit=next&&ready;stage.dataset.mode=orbit?'orbit':'compare';
  if(controls)controls.enabled=orbit;
  el('site-compare').setAttribute('aria-pressed',String(!orbit));
  el('site-orbit').setAttribute('aria-pressed',String(orbit&&focus==='library'));
  el('site-monument').setAttribute('aria-pressed',String(orbit&&focus==='monument'));
  el('site-entrance').setAttribute('aria-pressed',String(orbit&&focus==='entrance'));
  el('site-divider').hidden=orbit;el('site-orbit-hint').hidden=!orbit;
  el('site-model-label').textContent=orbit?text('3D 모델','3D model'):text('현장 배경 + 3D','Field background + 3D');
  canvas.tabIndex=orbit?0:-1;
  if(orbit){
    const monument=focus==='monument';
    camera.fov=45;camera.up.set(0,1,0);controls.minDistance=monument||focus==='entrance'?2.5:9;
    if(monument){camera.position.set(12.5,5.3,63);controls.target.set(0,6.5,46.63);}
    else if(arts&&focus==='entrance'){camera.position.set(-22,5.5,17);controls.target.set(-3.2,3.0,.7);}
    else if(arts){camera.position.set(-28,27,57);controls.target.set(22,20,-7);}
    else{camera.position.set(selected.id==='oblique'?74:47,40,76);controls.target.set(0,13,-19);}
    controls.update();canvas.focus({preventScroll:true});
    void openOrbitCampus();
  }
  applyCamera();
}
function selectExposure(){
  selected=views.find(v=>v.id===el('site-exposure').value)??views[0];
  image.src=base+selected.file;
  image.alt=siteName+text(' 현장 사진',' field photograph');
  el('site-source').href=selected.source;
  el('site-credit').textContent=selected.author+', '+(selected.date??selected.publication_date+text(' 공개',' published'));
  // Inside the frame the photograph's credit goes to the sidebar's 출처 with the model's, as the flight's do.
  const licence=el('site-license');
  creditInFrame('reality-view-field-photo',[
    {label:siteName+text(' 사진: ',' photograph: ')+el('site-credit').textContent,url:selected.source},
    {label:licence.textContent,url:licence.href},
    {label:text('모델과 측량 출처','Model and survey credits'),url:'/visual-assets/environment/urban_photography/attribution.md'}]);
  stage.style.setProperty('--ratio',selected.resolution[0]/selected.resolution[1]);
  setOrbit(false);
}
function split(){
  const value=Number(el('site-split').value);
  stage.style.setProperty('--split',value+'%');
  stage.classList.toggle('field-photo-all',value===100);stage.classList.toggle('field-model-all',value===0);
}
el('site-exposure').onchange=selectExposure;
el('site-compare').onclick=()=>setOrbit(false);el('site-orbit').onclick=()=>setOrbit(true);
el('site-monument').onclick=()=>setOrbit(true,'monument');
el('site-entrance').onclick=()=>setOrbit(true,'entrance');
el('site-split').oninput=split;
function dragDivider(event){
  const box=stage.getBoundingClientRect();
  el('site-split').value=Math.round(100*Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)));
  split();
}
stage.onpointerdown=event=>{
  if(!ready||orbit||event.button!==0)return;
  event.preventDefault();stage.setPointerCapture(event.pointerId);dragDivider(event);
};
stage.onpointermove=event=>{
  if(!orbit&&stage.hasPointerCapture(event.pointerId))dragDivider(event);
};
canvas.onkeydown=event=>{
  if(!orbit||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-'].includes(event.key))return;
  event.preventDefault();
  const delta=new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  if(event.key==='ArrowLeft')delta.theta-=.12;
  if(event.key==='ArrowRight')delta.theta+=.12;
  if(event.key==='ArrowUp')delta.phi-=.10;
  if(event.key==='ArrowDown')delta.phi+=.10;
  if(['+','='].includes(event.key))delta.radius/=1.15;
  if(event.key==='-')delta.radius*=1.15;
  camera.position.copy(controls.target).add(new T.Vector3().setFromSpherical(delta));
  controls.update();draw();
};
async function open(){
  const r=await fetch(base+(arts?'konkuk_arts_cameras.json':'sanghuh_cameras.json'),{signal:abort.signal});
  if(!r.ok)throw Error('Camera registration HTTP '+r.status);
  views=await r.json();
  if(params.get('photo')==='oblique')el('site-exposure').value='oblique';
  selectExposure();split();
  status.textContent=text('사진에 맞춰 3D 모델 여는 중','Loading the registered model');
  renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setClearColor(0,0);
  scene=new T.Scene();camera=new T.PerspectiveCamera(45,1,.1,850);
  scene.add(new T.HemisphereLight(0xfff6e6,0x889780,1.35));
  const sun=new T.DirectionalLight(0xffefd6,2.05);
  sun.position.set(.55,.74,.38);scene.add(sun);
  controls=new OrbitControls(camera,canvas);controls.enabled=false;controls.enablePan=false;
  controls.minDistance=9;controls.maxDistance=185;controls.maxPolarAngle=Math.PI*.53;
  controls.addEventListener('change',draw);
  let model,surveyed=false;
  try{
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]);
    const response=await fetch('/api/v1/drone/urban/campus',{signal});if(!response.ok)throw Error('Campus survey unavailable');
    site=(await response.json()).site;
    model=await (arts?loadSurveyedArts:loadSurveyedLibrary)(site,signal);surveyed=true;
  }catch(error){
    if(abort.signal.aborted)throw error;
    model=(await new GLTFLoader().loadAsync(base+(arts?'konkuk_arts.glb':'sanghuh_library.glb'))).scene;
    if(!arts)await registerLibraryPhotographs(model,abort.signal).catch(error=>{
      if(!abort.signal.aborted)console.warn('Library source photographs unavailable',error);
    });
  }
  if(abort.signal.aborted)return;
  const monument=!arts&&await loadPhotographedMonument(abort.signal);
  if(monument){scene.add(monument);el('site-monument').disabled=false;}
  if(arts){
    const tree=(await new GLTFLoader().loadAsync(base+'street_tree.glb')).scene;
    const box=new T.Box3().setFromObject(tree),centre=box.getCenter(new T.Vector3());
    const index=site?.trees?.length??0;
    artsTrees.forEach(([n,e,h,base],i)=>{
      const instance=tree.clone(),group=new T.Group(),scale=h/(box.max.y-box.min.y);
      instance.position.set(-centre.x,-box.min.y,-centre.z);
      group.add(instance);group.scale.setScalar(scale);group.position.fromArray(artsCoordinates(n,base,e));
      group.rotation.y=(index+i)*2.39996323-Math.atan2(roof.east[0]-roof.west[0],roof.east[1]-roof.west[1]);
      scene.add(group);
    });
  }
  scene.add(model);ready=true;el('site-orbit').disabled=false;
  el('site-entrance').disabled=!arts;
  stage.dataset.survey=surveyed?'complete':'facade';stage.dataset.ready='true';
  status.textContent=surveyed?'':text('외벽 모델, 측량 지붕 자료 연결 대기','Facade model, surveyed roof unavailable');
  observer=new ResizeObserver(applyCamera);observer.observe(stage);applyCamera();
  if(monument&&params.get('focus')==='monument')setOrbit(true,'monument');
  if(arts&&params.get('focus')==='entrance')setOrbit(true,'entrance');
}
open().catch(error=>{if(!abort.signal.aborted)status.textContent=text('3D 모델 열기 실패, ','Could not open the 3D model, ')+error.message;});
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  abort.abort();clearTimeout(refresh);campus?.dispose();observer?.disconnect();controls?.dispose();renderer?.dispose();
},{once:true});
