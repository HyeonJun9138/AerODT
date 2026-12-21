import {bindWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
const workspaceSlot = new URL(location.href).searchParams.get('adt_workspace');
if (workspaceSlot) bindWorkspace(window, workspaceSlot);
import {CameraStream, readCameraFrame} from '/communication/drone_camera_stream.js';
import {positionCameraFrame} from './street_camera_receipt_worker.js';
import {CameraNavigation} from '/visualization/drone_inertial_navigation.js';
import {CAMERA_ORDER} from '/visualization/drone_camera_rig.js';
import {metricAndPhysicalCameras,nativeCameraTile} from './lateral_camera_projection.js';
import {readStoredTheme, resolveTheme} from '../../../../../platform/web/design_system/theme.js';
import {SurroundPanel,recordedLook} from './surround_panel.js';
import {UrbanPerceptionPanel} from './urban_perception.js';
import {LandingApproach} from './landing_approach.js';
import {StreetPanel} from './street_panel.js';
import {CameraAircraftLights} from '/visualization/camera_aircraft_lights.js';
import {CameraIntraDecoder, canDecodeCameraAvc} from './camera_intra.js';
import {CAMPUS_CREDITS, creditInFrame} from './companion_credits.js';
import {HEADER_BYTES, LinkMeter, OBJECT_BYTES, RecognitionReceiver, RecognitionSender} from '/communication/drone_perception_link.js';
import {SENT_LABELS, mapRows, recognised} from './recognition_link.js';

const en = new URLSearchParams(location.search).get('lang') === 'en';
const options=new URLSearchParams(location.search), replay=options.has('replay');
const paired=options.get('layout')==='block'&&parent!==window;
const courseId=options.get('course');
const landingApproach=paired&&!replay&&['campus_landing','campus_landing_route'].includes(courseId)?new LandingApproach():null;
let pairedFinished=false,groundCameraReported=false;
if(paired)document.body.dataset.comparison='true';
const pictures = new CameraIntraDecoder();
const text = (ko, english) => en ? english : ko;
document.documentElement.lang = en ? 'en' : 'ko';
document.documentElement.dataset.theme = resolveTheme({stored: readStoredTheme(), prefersLight: matchMedia('(prefers-color-scheme: light)').matches});
document.title = text('AI Labs 카메라 수신기', 'AI Labs camera receiver');
if (en) for (const node of document.querySelectorAll('[data-en]')) node.textContent = node.dataset.en;
const grid = document.getElementById('camera-grid');
grid.setAttribute('aria-label', text('기체 기준 카메라', 'Body-mounted cameras'));
const inspector = document.getElementById('raw-inspector'), rawScroll = document.getElementById('raw-scroll');
const fitButton = document.getElementById('raw-fit'), nativeButton = document.getElementById('raw-native');
let inspected = null;
const names = {up: ['상방', 'Up'], down: ['하방', 'Down'], left: ['좌측', 'Left'], right: ['우측', 'Right'],front:['전방','Front'],rear:['후방','Rear']};
const cameraIds=[...CAMERA_ORDER,'front','rear'];
const panels = cameraIds.map((id, index) => {
  const figure = document.createElement('figure'), caption = document.createElement('figcaption');
  figure.dataset.camera = id;
  figure.hidden=index>=4;
  const name = document.createElement('strong'), axis = document.createElement('span');
  name.textContent = text(...names[id]);
  axis.textContent = id.toUpperCase();
  const heading = document.createElement('div'), inspect = document.createElement('button');
  heading.append(name);
  if (!en) heading.append(axis);
  inspect.type = 'button';
  inspect.disabled = true;
  inspect.textContent = text('원본 보기', 'Inspect');
  inspect.setAttribute('aria-label', name.textContent + text(' 원본 보기', ', inspect original'));
  inspect.onclick = () => openInspector(index);
  caption.append(heading, inspect);
  const picture = document.createElement('div'), canvas = document.createElement('canvas');
  picture.className = 'reality-picture';
  canvas.hidden = true;
  canvas.setAttribute('aria-label', name.textContent);
  picture.append(canvas);
  figure.append(caption, picture);
  grid.append(figure);
  return {figure,canvas, picture, inspect, ctx: canvas.getContext('2d', {alpha: false})};
});

function setInspectorScale(native) {
  rawScroll.classList.toggle('actual-pixels', native);
  fitButton.setAttribute('aria-pressed', String(!native));
  nativeButton.setAttribute('aria-pressed', String(native));
  if (native) {
    const canvas = panels[inspected].canvas;
    rawScroll.style.setProperty('--raw-native-width', (canvas.width / devicePixelRatio) + 'px');
    rawScroll.style.setProperty('--raw-native-height', (canvas.height / devicePixelRatio) + 'px');
    rawScroll.scrollLeft = (rawScroll.scrollWidth - rawScroll.clientWidth) / 2;
    rawScroll.scrollTop = (rawScroll.scrollHeight - rawScroll.clientHeight) / 2;
  }
}
function openInspector(index) {
  if (!latest || inspector.open) return;
  inspected = index;
  const {canvas} = panels[index];
  rawScroll.append(canvas);
  const rig=latest.observation?.rig,mount=index>=4?rig?.axial_mounts?.[index-4]:rig?.lateral_mounts?.find(m=>m.id===cameraIds[index])??rig?.vertical_mounts?.find(m=>m.id===cameraIds[index])??rig;
  const optics=mount?.hfov_deg?', '+mount.hfov_deg+'° '+(mount.projection==='rectilinear'?text('광각','wide-angle'):text('어안','fisheye')):'';
  document.getElementById('raw-title').textContent = text(...names[cameraIds[index]]) + ', ' + latest.width + ' × ' + latest.height+optics;
  inspector.show();
  setInspectorScale(false);
}
fitButton.onclick = () => setInspectorScale(false);
nativeButton.onclick = () => setInspectorScale(true);
document.getElementById('raw-close').onclick = () => inspector.close();
// A window over the page, not a modal (ADR 20261211_ai_labs_one_frame): Esc inside it closes it like the other windows.
inspector.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); inspector.close(); } });
inspector.onclose = () => {
  if (inspected === null) return;
  const {canvas, picture} = panels[inspected];
  picture.append(canvas);
  inspected = null;
  if (activeTab === 'raw') paintRaw();
};

const service = new SurroundPanel(text);
const street=new StreetPanel(document.getElementById('street-panel'),text,{recorded:replay,paired});
const urban = new UrbanPerceptionPanel(text,()=>Boolean(player?.playing));
urban.landing=Boolean(landingApproach);
urban.waterfront=urban.landing||courseId==='campus_lakeside';
if(landingApproach)urban.landingVehicleArea=()=>{
  const landing=street.catalog?.courses.find(course=>course.id===courseId)?.landing;
  return landing?.vehicle_verification_area??landing?.area??null;
};
function armLanding(enabled){
  landingApproach.arm(enabled);
  if(!enabled)parent.postMessage({type:'aerodt.block.landing_cancel',session},location.origin);
}
if(landingApproach){
  const {LandingOverlay}=await import('./landing_overlay.js');
  street.landingOverlay=new LandingOverlay(street.el('.street-map'),text,{
    onSelectPoint:point=>{landingApproach.choose('point');urban.selectLandingPoint(point);},
    onSelectMarker:source=>{landingApproach.choose(source);urban.selectLandingPoint(null);},
    onArm:armLanding,
  });
}
const airLights=new CameraAircraftLights();
urban.identifyAircraft=pose=>{
  return pose.reference&&street?.catalog?.courses.some(c=>c.traffic_profile&&
    Math.abs(c.origin.latitude-pose.reference[0])<1e-7&&Math.abs(c.origin.longitude-pose.reference[1])<1e-7);
};
urban.landmarksFor=pose=>street?.landmarksFor(pose)??[];
urban.roadMapFor=pose=>{
  const catalog=street?.catalog;
  const anchor=catalog&&street.anchorFor(catalog,pose.reference,street.course);
  return anchor?{anchor,paths:catalog.site.paths,trees:[...catalog.site.trees,...(catalog.site.observation_trees??[])],
    buildings:catalog.site.buildings}:null;
};
urban.wantsTerrain=()=>Boolean(street?.terrainEnabled);
urban.deferWidePreview=()=>Boolean(paired&&street?.active&&!street.inspector.open&&!street.terrainEnabled);
urban.terrainFor=pose=>street?.terrainEnabled?street.scene?.elevation?.nearby(pose.east_m,-pose.north_m):null;
// P2D: what crosses the link for each exposure in place of its six pictures is the recognition result, one message
// (/communication/drone_perception_link.js). The sender is the aircraft's end and the receiver the operator's: the
// map is drawn from what the receiver reads, and the bytes a second of the messages are set beside the pictures'.
const linkMeter=new LinkMeter(),linkSender=new RecognitionSender(),linkReceiver=new RecognitionReceiver();
// The messages are numbered on their own (an exposure that is not recognised sends none), so a gap is a lost message.
let linkNumber=0;
// The aircraft's latest forecast (its own state, from the flight), for its next message to carry.
let aircraftForecast=null;
// Every object in every message, for comparison with sending corrections only.
const everyMessageMeter=new LinkMeter();
// The bytes that say one object of the site's own map (a tree, a lamp) has come into view or left it: its number
// and kind. Which of them are in view changes slowly, so only the changes are counted.
const SITE_BYTES=3;
let sitesInView=new Set();
function siteChanges(still){
  const now=new Set(still.map(row=>row.mapKey??row.id));
  let changes=0;
  for(const key of now)if(!sitesInView.has(key))changes++;
  for(const key of sitesInView)if(!now.has(key))changes++;
  sitesInView=now;
  return changes;
}
urban.onStreetObjects=(pose,tracks,image,sequence,includesAircraft,detail,retainImage=false,landing)=>{
  if(!street?.active||pairedFinished||(paired&&!street.scene))return;
  if(paired){
    street.pose=pose;
    if(landingApproach)street.course=courseId;
    street.baseAnchor=street.anchorFor(street.catalog,pose.reference,street.course);
  }
  const observed=!includesAircraft&&urban.identifyAircraft(pose)?[...tracks,...airLights.read(image,pose)]:tracks;
  let guidance,report;
  if(landingApproach){
    street.landingCourse??=street.catalog?.courses.find(course=>course.id===courseId);
    const area=street.landingCourse?.landing?.area;
    const inside=row=>row&&area&&Math.hypot(row.north_m-area.north_m,row.east_m-area.east_m)<=area.radius_m;
    const optics=landing&&{sequence:landing.sequence,markers:landing.markers?.filter(inside),departure:landing.departure,
      point:landing.selectionId===(urban.landingSelectionId??0)&&inside(landing.point)?landing.point:null};
    report=landingApproach.observe(pose,tracks,optics);
    const available=pose.time_s-landingApproach.lastOptical<=.42;
    if(!available){report.stale=true;report.hold=true;}
    guidance={available,armed:report.armed,hold:report.hold,departureClear:available&&report.departureClear,target:report.target};
  }
  let link=null,drawn=observed,recognition=null;
  if(Number.isFinite(pose?.time_s)&&Number.isFinite(pose.north_m)&&Number.isFinite(pose.east_m)){
    // The aircraft's end: the road users and fliers it follows, as corrections. What stands still (trees, lamps) is
    // on the operator's own map of the site; of those in view only the numbers are counted.
    const sent=recognised(observed),still=observed.filter(row=>!SENT_LABELS.has(row.label));
    const message=linkSender.pack(linkNumber++,pose,sent,aircraftForecast),weighed=urban.exposurePicture;
    // The operator's end: the map's rows are made from the message alone.
    const received=linkReceiver.read(message);
    // Messages that never arrived (D2P): the aircraft is asked to say everything again in its next one.
    if(received.missed)linkSender.restart();
    // The aircraft's path ahead, as its intent in the messages says (drone_perception_link.js).
    street.setForecast(received.intent??null);
    drawn=[...mapRows(received),...still];recognition=message;
    linkMeter.add(pose.time_s,message.byteLength+SITE_BYTES*siteChanges(still),sent.length,weighed?.raw??0);
    everyMessageMeter.add(pose.time_s,HEADER_BYTES+OBJECT_BYTES*sent.length+SITE_BYTES*still.length,sent.length,0);
    const said=linkMeter.read();
    if(said){
      link={bytes_per_s:said.bytes_per_s,objects:said.objects,messages_hz:said.messages_hz,
        picture_raw_per_s:said.picture_bytes_per_s,picture_jpeg_per_s:(weighed?.jpeg??0)*said.messages_hz};
      const kept=new Map();
      for(const row of still)kept.set(row.label,(kept.get(row.label)??0)+1);
      Object.assign(street.host.dataset,{linkBytesPerS:link.bytes_per_s.toFixed(0),linkObjects:link.objects.toFixed(1),
        linkPictureRawPerS:link.picture_raw_per_s.toFixed(0),linkPictureJpegPerS:link.picture_jpeg_per_s.toFixed(0),
        linkEveryMessageBytesPerS:(everyMessageMeter.read()?.bytes_per_s??0).toFixed(0),linkSentNow:String(received.sent),
        linkReasons:Object.entries(linkSender.reasons).map(([why,count])=>why+':'+count).join(','),
        linkUnsent:[...kept].map(([label,count])=>label+':'+count).join(',')});
    }
  }
  street.setObjects(drawn,pose);
  street.observeTerrain(image,pose,detail?.terrainMask);
  const displayed=street.picture(image,detail,retainImage);
  street.host.dataset.frame=String(sequence);
  street.host.dataset.time=String(pose.time_s);
  if(report&&street.recordLanding(report,landing)&&landing?.bitmap)landing.bitmap=null;
  if(paired)parent.postMessage({type:'aerodt.block.exposure',session,sequence,time:pose.time_s,
    ...(guidance?{landing:guidance}:{}),...(link?{link}:{}),...(recognition?{recognition}:{})},location.origin);
  return displayed;
};
urban.onStreetError=message=>{if(street?.active)street.inferenceError(message);};
if(paired)urban.onCameraSlot=requestFrame;
if(replay)urban.replayReference=(...args)=>player?.stereoReference(...args);
const fieldPhotos=document.getElementById('open-field-photos');
if(en)fieldPhotos.search='?lang=en';
let latest = null, activeTab = 'raw';
function paintRaw() {
  if (!latest) return;
  const {width, height} = latest;
  grid.classList.toggle('six-cameras',Boolean(latest.physical||latest.atlas));
  panels.forEach(({figure,canvas, ctx, inspect}, i) => {
    figure.hidden=i>=4&&!latest.atlas&&!latest.physical;
    if(figure.hidden)return;
    if (inspected !== null && inspected !== i) return;
    if (canvas.width !== width || canvas.height !== height) {canvas.width = width; canvas.height = height;}
    const photo=latest.physical??latest.atlas??latest.bitmap,tile=latest.atlas?nativeCameraTile(photo,i):i;
    ctx.drawImage(photo,(tile%2)*width,Math.floor(tile/2)*height,width,height,0,0,width,height);
    canvas.hidden = false;
    inspect.disabled = false;
  });
}
const tabs = ['street','raw','service','urban'].map(name => ({name, button: document.getElementById('tab-' + name),
  panel: document.getElementById(name + '-panel')}));
function selectTab(name) {
  if(landingApproach&&activeTab==='street'&&name!=='street')armLanding(false);
  if((name==='street')!==Boolean(urban.streetOnly))urban.setActive(false);
  activeTab = name;
  document.body.dataset.street=String(name==='street');
  for (const {name: id, button, panel} of tabs) {
    const selected = id === name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  }
  service.setActive(name === 'service');
  urban.streetOnly=name==='street';
  if(name==='street'){
    void street.open();
    if(latest?.observation){street.position(latest.observation);street.picture(latest.physical??latest.atlas??latest.bitmap);}
  }else if(street?.active)street.close();
  urban.setActive(name === 'urban'||name==='street');
  if (name === 'raw') paintRaw();
  syncCameraActivity();
  player?.updateLink();
}
for (const {name, button} of tabs) {
  button.onclick = () => selectTab(name);
  button.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const shown = tabs.filter(tab => !tab.button.hidden), at = shown.findIndex(tab => tab.name === name);
    const target = shown[event.key === 'Home' ? 0 : event.key === 'End' ? shown.length-1 :
      (at+(event.key==='ArrowRight'?1:-1)+shown.length)%shown.length];
    selectTab(target.name);
    target.button.focus();
  };
}
const materialButton=document.getElementById('open-material-view');
// 도심 인지 and the accumulated photographic 3D are drawn from the campus surface model. While the server has none
// installed (`campus.surface`, 2026-12-12: surface recognition was set aside) neither is offered, rather than a view
// that can only answer with an error; the 리얼리티 뷰 tab answers with the six-lens traffic detector either way.
let surfaceModel=true;
fetch('/api/v1/drone/urban/training',{cache:'no-store'}).then(response=>response.ok?response.json():null).then(registry=>{
  if(registry?.campus?.surface!==false)return;
  surfaceModel=false;
  document.getElementById('tab-urban').hidden=true;materialButton.hidden=true;
  if(activeTab==='urban')selectTab('street');
}).catch(()=>{});
materialButton.onclick=()=>{
  const angles=service.mode==='panorama'&&service.view?.lookAngles();
  if(angles)urban.nextMaterialLook={angles,heading:service.sample?.observation?.heading_deg};
  urban.select.value='spatial_material';urban.select.dispatchEvent(new Event('change'));
  selectTab('urban');urban.select.focus();
};
const status = document.getElementById('connection');
const simTime = document.getElementById('sim-time'), seq = document.getElementById('sequence');
const rate = document.getElementById('rate'), resolution = document.getElementById('resolution');
const lens = document.getElementById('lens'), cameraHeight = document.getElementById('camera-height');
const messages = {
  connecting: ['서버 연결 중', 'Connecting'],
  waiting: ['송신 대기', 'Waiting for source'],
  ready: ['첫 영상 대기', 'Waiting for pictures'],
  live: ['수신 중', 'Receiving'],
  stale: ['수신 지연', 'Frames delayed'],
  disconnected: ['서버 재연결 중', 'Reconnecting'],
  invalid: ['시험 비행에서 수신 창을 여세요', 'Open the receiver from a test flight'],
  error: ['프레임 판독 오류', 'Frame decode error'],
  replay: ['기록 재생', 'Recorded footage'],
};
function setStatus(value) {
  if (status.dataset.state === value && status.textContent === text(...messages[value])) return;
  status.dataset.state = value;
  status.textContent = text(...messages[value]);
}

let stream, cameraPort, receiptWorker, handshake, connectingStream=false, closed=false;
let online=false,outstanding=false,epoch=0,lastAt=null,decodingEpoch=null,deferred=null;
let streetCredits=0;
const localRecognition=['127.0.0.1','localhost','[::1]'].includes(location.hostname)&&options.get('precision')!=='1';
let bufferedCamera=null;
function releaseBufferedCamera(){
  bufferedCamera?.bitmap.close();bufferedCamera=null;
}
const arrivals = [];
let navigation=new CameraNavigation();
let player,recordingId=null,autoRecord=options.get('record')==='1',recordPending=false;
const recordLink=document.getElementById('last-recording');
const recordFeedback=document.getElementById('record-feedback');
function recordCommand(command){
  if(cameraPort&&command==='record'){autoRecord=true;void useCameraStream();return;}
  if(stream?.socket?.readyState!==WebSocket.OPEN||recordPending)return;
  recordPending=true;stream.socket.send(command);
}
function recordState(message){
  const [state,id]=message.split(':');
  recordPending=false;recordingId=state==='recording'?id:null;
  // The flight window says the same beside its 원본 기록 tick (block_comparison.js).
  recordFeedback.dataset.state=state==='recording-error'?'error':recordingId?'recording':'closed';
  recordFeedback.textContent=state==='recording-error'?text('기록을 저장하지 못했습니다.','Could not save the recording.'):
    recordingId?text('원본 저장 중','Saving originals'):text('원본 저장 종료','Recording closed');
  if(id){
    const url=new URL(location.href);url.hash='';url.searchParams.delete('record');url.searchParams.set('replay',id);
    recordLink.href=url.href;recordLink.hidden=false;
  }
}
function reset(state) {
  epoch++;groundCameraReported=false;
  landingApproach?.reset();
  releaseBufferedCamera();
  deferred = null;
  online = outstanding = false;
  streetCredits=0;
  if (state === 'disconnected' || state === 'waiting') {
    recordPending = false;
    if (recordingId) {
      recordingId = null;
      recordFeedback.dataset.state = 'closed';
      recordFeedback.textContent = text('연결이 종료되었습니다. 저장 기록에서 마지막 프레임을 확인하세요.','Connection closed. Open the recording to inspect its last frame.');
    }
  }
  lastAt = null;
  arrivals.length = 0;
  navigation=new CameraNavigation();
  latest?.bitmap.close();latest?.atlas?.close();latest?.physical?.close();
  latest = null;
  materialButton.hidden=true;
  document.getElementById('campus-imagery-credit').hidden=true;
  service.frame(null);
  airLights.reset();
  if(street?.active)street.reset();
  urban.frame(null);
  if (inspector.open) inspector.close();
  for (const {canvas, inspect} of panels) {canvas.hidden = true; inspect.disabled = true;}
  for (const field of [simTime, seq, rate, resolution, lens, cameraHeight]) field.textContent = '—';
  setStatus(state);
}
function syncCameraActivity(){
  if(!receiptWorker||!cameraPort)return;
  const active=activeTab==='street'&&!document.hidden&&!pairedFinished;
  if(!active)streetCredits=0;
  cameraPort.postMessage({type:'camera-active',active});
}
function requestFrame() {
  if (!online || outstanding || pairedFinished || document.hidden || (!cameraPort&&stream?.socket?.readyState!==WebSocket.OPEN)) return;
  if(paired&&activeTab==='street'&&!recordingId){
    if(urban.loadingLive||urban.liveFrames?.size>=urban.liveCapacity())return;
    if(decodingEpoch===epoch)return;
    const pending=urban.busy&&latest&&urban.cameraSequence!==latest.sequence;
    if(pending&&(!cameraPort||bufferedCamera))return;
  }
  if(bufferedCamera){
    const next=bufferedCamera;bufferedCamera=null;
    void decode(next,epoch);return;
  }
  if(cameraPort&&localRecognition&&activeTab==='street'&&!recordingId&&!urban.liveFailed){
    const capacity=urban.liveFrames?urban.liveCapacity()-urban.liveFrames.size:1;
    const rgba=urban.activeModel?.wide_traffic?.rgba&&urban.waterfront;
    const lanes=rgba?urban.liveFrameLimit():urban.activeModel?.wide_traffic&&urban.waterfront?3:2;
    const request=rgba?(urban.activeModel.wide_traffic.rgb_tiles?'next-street-rgb':'next-street-rgba'):'next-street';
    while(streetCredits<Math.min(lanes,capacity)){streetCredits++;cameraPort.postMessage(request);}
    return;
  }
  if(streetCredits)return;
  outstanding = true;
  if(cameraPort){cameraPort.postMessage('next');return;}
  // The spatial receiver consumes the latest exposure after each inference.
  // Keep a second native picture in flight for raw viewing or full-rate recording.
  const spatial = activeTab==='street'||(activeTab === 'urban' && (urban.mode === 'spatial' || urban.mode === 'spatial_top'));
  stream.socket.send(latest?.width >= 2048 && (!spatial || recordingId) ? 'next2' : 'next');
}
function receive(data) {
  if (typeof data === 'string') {
    if(/^(recording:|recorded:|recording-error)/.test(data)){recordState(data);return;}
    reset(data === 'online' ? 'ready' : 'waiting');
    online = data === 'online';
    recordPending=false;
    if(online&&autoRecord){autoRecord=false;recordCommand('record');}
    requestFrame();
    return;
  }
  outstanding = false;
  let frame;
  try {
    frame = positionedExposure(data);
  } catch {
    setStatus('error');
    requestFrame();
    return;
  }
  if (decodingEpoch === epoch) {deferred = frame; return;}
  if (latest?.width >= 2048 && (!paired||activeTab!=='street'||recordingId)) requestFrame();
  void decode(frame, epoch);
}

function positionedExposure(data, recordedPose) {
  return positionFrame(readCameraFrame(data),recordedPose);
}

function positionFrame(frame,recordedPose){
  return positionCameraFrame(frame,replay?null:navigation,recordedPose);
}
function reportAlignedCamera(frame){
  if(paired&&!replay&&!groundCameraReported&&frame.observation?.navigation_source){
    groundCameraReported=true;
    parent.postMessage({type:'aerodt.block.camera.ready',session,sequence:frame.sequence,time:frame.time},location.origin);
  }
}
async function decode(frame, generation, signal, fallback) {
  decodingEpoch = generation;
  let bitmap,atlas,physical;
  try {
    const {sequence,time,observation}=frame;
    bitmap = frame.bitmap??await pictures.bitmap(frame, fallback);
    if (epoch !== generation || signal?.aborted) return;
    const width=bitmap.width/2;
    let height=bitmap.height/2;
    const wideOnly=Boolean(observation?.rig?.vertical_mounts&&activeTab==='street'&&!replay&&
      urban.activeModel?.wide_traffic&&!urban.liveFailed&&typeof OffscreenCanvas==='function');
    if(bitmap.height===3*width&&observation?.rig?.axial_mounts?.length===2){
      height=width;
      if(wideOnly){
        physical=bitmap;
      }else if(observation.rig.lateral_mounts?.length===2){
        atlas=await metricAndPhysicalCameras(bitmap,observation.rig);
        if(observation.rig.vertical_mounts)physical=bitmap;else bitmap.close();
      }else atlas=bitmap;
      if(!wideOnly){
        bitmap=null;
        bitmap=await createImageBitmap(atlas,0,0,2*width,2*height);
      }
      if(epoch!==generation||signal?.aborted)return;
    }
    if(!Number.isInteger(width)||!Number.isInteger(height))throw new Error('Invalid camera tile');
    reportAlignedCamera(frame);
    latest?.bitmap.close();latest?.atlas?.close();latest?.physical?.close();
    latest = {sequence, observation, width, height, bitmap, atlas, physical, wideOnly, replay,pass:frame.pass,groundScan:frame.groundScan,
      liveStreet:Boolean(cameraPort&&paired&&localRecognition&&activeTab==='street'&&!recordingId&&
        observation?.model_id==='camera'&&observation.version===2)};
    materialButton.hidden=!surfaceModel||observation?.version!==2||observation.model_id!=='camera';
    document.getElementById('campus-imagery-credit').hidden=observation?.version!==2;
    bitmap=null;atlas=null;physical=null;
    if (activeTab === 'raw') paintRaw();
    if(street?.active&&!street.observedPose){
      const pose=latest.observation;
      if(pose)street.position(pose);
      street.picture(latest.physical??latest.atlas??latest.bitmap);
    }else if(street?.active&&!paired&&!street.opticalError&&latest.observation?.time_s-street.observedPose.time_s>1.5){
      street.notice(text('새 카메라 관측 대기','Waiting for the next camera observation'));
    }
    service.frame(latest);
    urban.frame(latest);
    lastAt = performance.now();
    arrivals.push(lastAt);
    while (arrivals.length > 2 && lastAt - arrivals[0] > 2000) arrivals.shift();
    rate.textContent = arrivals.length < 2 ? '—' : (1000 * (arrivals.length - 1) / (lastAt - arrivals[0])).toFixed(1) + ' fps';
    simTime.textContent = time.toFixed(2) + ' s';
    seq.textContent = String(sequence);
    resolution.textContent = width + ' × ' + height;
    const rig=observation?.rig;
    lens.textContent=rig?.vertical_mounts?text('6방향 광각, 수평 ','6 wide-angle cameras, horizontal ')+rig.axial_mounts[0].hfov_deg+'°, '+text('상하 ','vertical ')+rig.vertical_mounts[0].hfov_deg+'°':rig?.projection==='equidistant'?rig.hfov_deg+text('° 어안','° fisheye')+
      (latest.atlas?', '+rig.axial_mounts[0].hfov_deg+text('° 전후 광각','° front/rear wide-angle'):''):'—';
    cameraHeight.textContent = Number.isFinite(observation?.height_m) ? observation.height_m.toFixed(2) + ' m' : '—';
    setStatus(replay?'replay':'live');
    return true;
  } catch {
    if (epoch === generation && !signal?.aborted) {
      setStatus('error');
      if (!replay && frame.format === 'avc' && stream?.socket?.readyState === WebSocket.OPEN) {
        stream.url.searchParams.delete('intra');
        stream.socket.send('jpeg');
      }
    }
  } finally {
    bitmap?.close();atlas?.close();physical?.close();
    if (epoch === generation && !signal?.aborted) {
      decodingEpoch = null;
      if (deferred) {
        const next = deferred;
        deferred = null;
        if (latest?.width >= 2048) requestFrame();
        void decode(next, generation);
      } else requestFrame();
    }
  }
}

const session = location.hash.slice(1);
if(paired)document.addEventListener('aerodt:block-present',event=>{
  const d=event.detail;
  if(d?.session===session&&Number.isFinite(d.time)){
    street.setPilot(Boolean(d.manual));
    // The aircraft's own forecast, which its next message carries down as its intent; the wind it flies in, which
    // the operator set.
    aircraftForecast=d.forecast??null;street.setWind(d.wind??null);
    // GPS 끊김 시험: where the down lens's pictures put the aircraft (visual_fix_link.js), drawn before the map is.
    street.setVisualFix?.(d.visualFix??null);
    street.present(d.time,d.landing,d.landingStale,d.lead,d.advance);
  }
});
// How the reconstruction looks is chosen in this view (street_panel.js `3D 모델 | 실사화`). The photograph is of the
// reconstruction drawn from the recognition messages at this map's viewpoint. The site's optical scene is the
// aircraft page's, so that picture is asked for there (block_comparison.js operatorPicture) and painted here.
const operatorPictures=new Map();let operatorPictureId=0,photoRateSaid=0;
const operatorPicture=(width,height)=>new Promise((resolve,reject)=>{
  const id=++operatorPictureId;operatorPictures.set(id,{resolve,reject});
  parent.postMessage({type:'aerodt.block.operator-picture',session,id,width,height},location.origin);
});
if(paired){
  street.onLook=look=>parent.postMessage({type:'aerodt.block.look',session,look},location.origin);
  street.onView=view=>parent.postMessage({type:'aerodt.block.view',session,...view},location.origin);
  street.onPhotoRate=hz=>{
    const now=performance.now();
    if(now-photoRateSaid<500)return;
    photoRateSaid=now;parent.postMessage({type:'aerodt.block.photoreal-rate',session,hz},location.origin);
  };
}
if(paired)window.addEventListener('message',event=>{
  const m=event.data;
  if(event.source!==parent||event.origin!==location.origin||m?.session!==session)return;
  if(m.type==='aerodt.block.landed'){pairedFinished=true;syncCameraActivity();releaseBufferedCamera();}
  if(m.type==='aerodt.block.photoreal'&&Array.isArray(m.student?.size)&&Array.isArray(m.most)){
    street.offerPhotoreal({student:m.student,most:m.most,take:operatorPicture},m.look);
  }
  if(m.type==='aerodt.block.operator-picture'){
    const asked=operatorPictures.get(m.id);operatorPictures.delete(m.id);
    if(!asked)m.picture?.close?.();
    else if(m.picture){if(m.view)m.picture.view=m.view;asked.resolve(m.picture);}
    else asked.reject(Error(m.error||'No picture'));
  }
});
function closeLocalCamera(){
  clearTimeout(handshake);
  if(cameraPort){cameraPort.postMessage('close');cameraPort.close();cameraPort=null;}
  if(receiptWorker){
    // A worker which failed may no longer be able to relay the close command.
    parent.postMessage({type:'aerodt.block.camera.closed',session},location.origin);
    receiptWorker.terminate();receiptWorker=null;
  }
}
async function useCameraStream(){
  closeLocalCamera();
  document.documentElement.dataset.cameraReceipt='websocket';
  streetCredits=0;
  if(stream||connectingStream||closed)return;
  connectingStream=true;
  reset('connecting');
  try{
    const avc=await canDecodeCameraAvc();
    if(closed)return;
    stream=new CameraStream(window,session,'receiver',receive,state=>reset(state==='open'?'waiting':state),1,avc);
    stream.connect();
  }finally{connectingStream=false;}
}
function connectLocalCamera(){
  const channel=new MessageChannel();
  let input=channel.port1;
  if(localRecognition&&urban.waterfront&&typeof Worker==='function'){
    const relay=new MessageChannel();
    try{
      const worker=receiptWorker=new Worker(new URL('./street_camera_receipt_worker.js',import.meta.url),{type:'module'});
      worker.onerror=()=>{if(receiptWorker===worker&&!closed)void useCameraStream();};
      worker.postMessage(null,[channel.port1,relay.port2]);
      input=relay.port1;
    }catch{
      receiptWorker?.terminate();receiptWorker=null;
      relay.port1.close();relay.port2.close();
    }
  }
  document.documentElement.dataset.cameraReceipt=receiptWorker?'worker':'message-port';
  const port=cameraPort=input;
  syncCameraActivity();
  const recyclePixels=buffer=>{
    if(cameraPort===port&&!closed&&!pairedFinished)port.postMessage({type:'recycle-street-rgba',buffer},[buffer]);
  };
  port.onmessage=({data})=>{
    if(cameraPort!==port||pairedFinished){data?.bitmap?.close();return;}
    if(data==='online'){clearTimeout(handshake);receive('online');return;}
    if(data==='fallback'){void useCameraStream();return;}
    if(receiptWorker&&data?.type==='camera-receipt-stats'){
      Object.assign(status.dataset,{receivedFrames:String(data.received),receivedFrame:String(data.sequence),
        supersededFrames:String(data.superseded),waitingFrames:String(data.waiting)});
      return;
    }
    if(data?.pass)streetCredits=Math.max(0,streetCredits-1);
    outstanding=false;
    const pixels=data?.pass==='traffic'&&data.pixels instanceof Uint8Array&&
      data.width===896&&data.height===1344&&(data.pixels.length===data.width*data.height*4||
        (urban.activeModel?.wide_traffic?.rgb_tiles&&data.pixels.length===data.width*data.height*3));
    if((!pixels&&!(data?.bitmap instanceof ImageBitmap))||!Number.isSafeInteger(data.sequence)||
      !Number.isFinite(data.time)||data.observation?.version!==2){data?.bitmap?.close();void useCameraStream();return;}
    try{
      const frame=receiptWorker&&data.positioned?data:positionFrame(data);
      if(pixels){
        reportAlignedCamera(frame);
        // The street worker owns this sensor buffer. Keep the most recent
        // decoded picture available for Raw and rely on the worker's preview
        // for the synchronized perception result.
        if(activeTab==='street'&&urban.activeModel?.wide_traffic?.rgba&&!urban.liveFailed){
          urban.frame({...frame,width:frame.width/2,height:frame.height/3,liveStreet:true,wideOnly:true,recyclePixels});
        }else recyclePixels(frame.pixels.buffer);
        requestFrame();return;
      }
      // Capture can fill one additional native bitmap while the preceding RGB
      // is submitted. Only its owner advances navigation and releases the pixels.
      if(activeTab==='street'&&urban.busy&&latest&&urban.cameraSequence!==latest.sequence){
        releaseBufferedCamera();bufferedCamera=frame;
      }
      else void decode(frame,epoch);
    }
    catch{data.bitmap?.close();void useCameraStream();}
  };
  handshake=setTimeout(useCameraStream,3500);
  parent.postMessage({type:'aerodt.block.camera',session},location.origin,[channel.port2]);
}
if(replay){
  // Inside the frame the campus credits go to the sidebar's 출처, as the flight's do.
  creditInFrame('reality-view-recordings',CAMPUS_CREDITS);
  document.getElementById('camera-playback').setAttribute('aria-label',text('카메라 기록 재생','Camera recording playback'));
  document.getElementById('replay-time').setAttribute('aria-label',text('기록 프레임 탐색','Seek recorded frames'));
  const {CameraRecordingPlayer}=await import('./camera_recording_player.js');
  player=new CameraRecordingPlayer(text,()=>reset('replay'),(packet,pose,signal,fallback)=>decode(positionedExposure(packet,pose),epoch,signal,fallback),
    ()=>activeTab==='street'?'street':activeTab==='service'?service.mode:activeTab==='urban'?urban.mode:'raw',
    ()=>activeTab==='service'?(service.view?.lookAngles()??service.initialLook):
      urban.nextMaterialLook?.angles??urban.spatial?.photographicLook(),
    ()=>activeTab==='service' ? service.followedSite() :
      urban.spatial?.focusedTrack!=null&&(urban.focusKind||'traffic'));
  service.onLookChange=()=>player.updateLink();
    urban.onFocusChange=()=>player.updateLink();
  const view=options.get('view');
    urban.focusKind=options.get('focus');
    urban.wantTrafficFocus=['traffic','person','car','bird','bicycle','van','bus'].includes(urban.focusKind)&&['spatial_photo','spatial_material'].includes(view);
  if(view==='street'){selectTab('street');}
  else if(view==='top'||view==='orbit'||view==='panorama'){
    if(view==='panorama'){
      if(options.get('focus')==='monument')service.setFollow(true,'monument');
      else if(options.get('focus')==='entrance')service.setFollow(true,'entrance');
      else if(options.get('focus')==='arts')service.setFollow(true,'library');
      else service.restoreLook(options.get('look'));
    }
    service.setMode(view);selectTab('service');
  }else if(Array.from(urban.select.options).some(option=>option.value===view)){
    const angles=recordedLook(options.get('look'));
    if(view==='spatial_material'&&angles&&!urban.wantTrafficFocus)urban.nextMaterialLook={angles};
    urban.select.value=view;urban.select.dispatchEvent(new Event('change'));selectTab('urban');
  }
  urban.select.addEventListener('change',()=>player.updateLink());
  for(const button of Object.values(service.modes))button.addEventListener('click',()=>player.updateLink());
  setStatus('replay');void player.list(options.get('replay'),options.get('t'));
}else if (/^[0-9a-f]{32}$/.test(session)) {
  if(options.get('view')==='spatial')selectTab('urban');
  if(options.get('view')==='street')selectTab('street');
  if(paired&&options.get('transport')==='bitmap'&&!autoRecord&&typeof MessageChannel==='function')connectLocalCamera();
  else await useCameraStream();
} else setStatus('invalid');
const clock = setInterval(() => {
  if (online && lastAt !== null && performance.now() - lastAt > 2500) {
    setStatus('stale');
    rate.textContent = '—';
  }
}, 500);
document.addEventListener('visibilitychange',()=>{syncCameraActivity();requestFrame();});
window.addEventListener('hashchange', () => location.reload());
window.addEventListener('pagehide', () => {closed=true;epoch++; releaseBufferedCamera();clearInterval(clock);closeLocalCamera(); player?.dispose();stream?.close(); pictures.dispose(); urban.dispose(); street?.dispose();service.dispose(); latest?.bitmap.close();latest?.atlas?.close();latest?.physical?.close();}, {once: true});
