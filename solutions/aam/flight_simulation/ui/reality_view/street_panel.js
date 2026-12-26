import {nativeCameraTile,drawPhysicalCameras} from './lateral_camera_projection.js';
import {iconSvg} from '../../../../../platform/web/shell/icons.js';
import {currentTheme} from '../../../../../platform/web/design_system/theme.js';
import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
const ko=['','보행자','승용차','새','나무','건물','','','가로등','자전거','킥보드','배송 탑차','버스','드론','개','어린이'];
const en=['','Pedestrian','Car','Bird','Tree','Building','','','Street lamp','Bicyclist','Scooter rider','Van','Bus','Drone','Dog','Child'];
const vehicles=new Set([2,11,12]);
const vehicleFaces={
  front:['전면','Front'],rear:['후면','Rear'],side_left:['좌측면','Left side'],side_right:['우측면','Right side'],
  roof:['상면','Roof'],end:['앞뒤 미확인','End visible'],side:['측면','Side'],
};
const fmtHeading=h=>String(Math.round((h%360+360)%360)%360).padStart(3,'0')+'°';
function putText(node, value){if(node.textContent!==value)node.textContent=value;}
// Where a wind blows from, to the nearest of eight bearings.
const windFrom=(deg,names)=>names[Math.round((((deg%360)+360)%360)/45)%8];
// How many photographs of the reconstruction are asked for a second at most (photoreal_layer.js mostHz).
const PHOTO_HZ=15;
// When the map itself draws slowly, the photographs come no more than this often (PhotorealLayer.rateNow).
const PHOTO_LEAST_HZ=6;
// The map draws a picture at every exposure of the cameras, 25 a second (40 ms apart): while it keeps to that the
// photographs come at the most, and from 60 ms apart (under 17 a second) at the least, as before when the page is
// busy (2026-12-13: with 25 and 50 ms, a page at ease had only about 8 a second).
const PHOTO_MOST_UNTIL_MS=45,PHOTO_LEAST_FROM_MS=60;
// Where this aircraft will be over the next seconds, by its own forecast (flight_forecast.py, handed to the map with
// setForecast): `seconds` from the moment `pose` shows to its displacement [east, up, south] in metres. Null without
// a forecast made for about that moment.
function ownWay(forecast,pose){
  if(!forecast?.points?.length||!Number.isFinite(pose.time_s)||Math.abs(forecast.time_s-pose.time_s)>1.2)return null;
  const level=forecast.altitude_m??forecast.points[0][2],times=[0],places=[[0,0,0]];
  forecast.points.forEach(([north,east,altitude],index)=>{
    const ahead=forecast.time_s+(index+1)*forecast.interval_s-pose.time_s;
    if(ahead<.1)return;
    times.push(ahead);places.push([east-pose.east_m,altitude-level,-north+pose.north_m]);
  });
  return seconds=>{
    let i=1;
    while(i<times.length-1&&times[i]<seconds)i++;
    if(times.length<2||seconds>=times.at(-1))return places.at(-1);
    const f=(seconds-times[i-1])/(times[i]-times[i-1]),a=places[i-1],b=places[i];
    return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f,a[2]+(b[2]-a[2])*f];
  };
}

export class StreetPanel {
  constructor(host,text,{sample=false,recorded=false,paired=false}={}){
    this.host=host;this.text=text;this.sample=sample;this.labels=text(ko,en);this.paired=paired;this.exposures=[];
    this.tags=new Map();this.last=[];this.mode='orbit';
    this.terrainEnabled=false;this.terrainQueue=[];this.terrainTimes=[];this.terrainGeneration=0;
    host.classList.add('street-panel');
    const t=text;
    const layers=`<button type="button" data-walls aria-pressed="false">${t('관측 건물','Observed buildings')}</button>
          <button type="button" data-furniture aria-pressed="false" title="${t('수목과 가로등','Trees and street lamps')}">${t('지도 시설','Map fixtures')}</button>`;
    const terrain=`<button type="button" data-terrain aria-pressed="false" ${sample?'hidden':''}>${t('관측 지형','Observed terrain')} <span data-terrain-status>${t('꺼짐','Off')}</span></button>`;
    const cameras=t('카메라','Cameras'),objects=t('관측 객체','Detections'),display=t('지도 표시','Map layers');
    const directions=t(['상방','하방','좌측','우측','전방','후방'],['Up','Down','Left','Right','Front','Rear']);
    const toggle=(target,icon,label,caption='')=>`<button type="button" class="adt-btn adt-icon-btn adt-btn--quiet" popovertarget="${target}" title="${label}" aria-label="${label}">${iconSvg(icon)}${caption&&'<span>'+caption+'</span>'}</button>`;
    host.innerHTML=`
      <header class="street-heading">
        <div class="adt-seg" role="group" aria-label="${t('지도 시점','Map view')}">
          <button type="button" data-mode="orbit" aria-pressed="true">${paired?iconSvg('orbit',{size:16}):''}3D</button>
          <button type="button" data-mode="top" aria-pressed="false">${paired?iconSvg('fit',{size:16}):''}${t('탑뷰','Top view')}</button></div>
        ${paired?`<div class="adt-seg" role="group" data-looks aria-label="${t('재구성 모습','Reconstruction look')}" hidden>
          <button type="button" data-look="model" aria-pressed="true">${t('3D 모델','3D models')}</button>
          <button type="button" data-look="photo" aria-pressed="false">${t('실사화','Photoreal')}</button></div>`:''}
        <div class="street-tools">${toggle('street-layers','layers',display)}
          <button type="button" data-open-rig class="adt-btn adt-icon-btn adt-btn--quiet" ${paired?'disabled':'hidden'} aria-label="${cameras}" title="${paired?t('카메라 영상 대기','Waiting for camera images'):cameras}">${iconSvg('camera')}<span>${cameras}</span></button>
          ${paired?toggle('street-detections','list',objects,t('객체','Objects')):''}</div></header>
      <div class="street-workspace">
        <section class="street-map" aria-label="${t('기체와 주변 객체 지도','Aircraft and nearby objects')}">
          <canvas class="street-world" tabindex="0" aria-label="${t('드래그로 회전, 오른쪽 드래그로 이동, 휠이나 두 손가락으로 확대','Drag to orbit, right-drag to pan, scroll or pinch to zoom')}"></canvas>
          <canvas class="street-veil" aria-hidden="true" hidden></canvas>
          <div class="street-tags" aria-hidden="true"></div>
          <div id="street-layers" class="street-menu" popover aria-label="${display}">
            <button type="button" data-labels aria-pressed="false">${t('객체 이름','Object labels')}</button>
            <button type="button" data-motion-details aria-pressed="false">${t('이동 흔적과 방향','Trails and directions')}</button>
            <button type="button" data-locator aria-pressed="${!paired}">${t('미니맵','Minimap')}</button>${layers}${terrain}
            <div class="street-fix"><output data-coords></output>${paired?'':'<small data-nav></small>'}</div>
          </div>
          <small class="street-ground-readout" data-ground-readout role="status" hidden></small>
          <div class="street-compass" aria-label="${t('북쪽','North')}"><span>N</span><i><svg viewBox="0 0 16 32" aria-hidden="true"><path data-north d="M8 3.4 11.6 15.6H4.4Z"/><path data-south d="M8 28.6 11.6 16.4H4.4Z"/></svg></i></div>
          <output class="street-wind" data-wind hidden>${iconSvg('arrow',{size:16})}<span></span></output>
          <div class="street-zoom"><button type="button" data-recenter aria-label="${t('기체 중심','Center on aircraft')}" title="${t('기체 중심','Center on aircraft')}">${iconSvg('locate')}</button>
            <button type="button" data-zoom="1.25" aria-label="${t('확대','Zoom in')}" title="${t('확대','Zoom in')}">${iconSvg('plus')}</button>
            <button type="button" data-zoom="0.8" aria-label="${t('축소','Zoom out')}" title="${t('축소','Zoom out')}">${iconSvg('minus')}</button></div>
          <canvas class="street-locator" width="320" height="216" aria-label="${t('캠퍼스 안에서의 현재 위치, 북쪽이 위','Current position on the campus, north up')}" hidden></canvas>
          ${paired?'':`<small class="street-credit"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>, <a href="https://www.vworld.kr/" target="_blank" rel="noopener">VWorld</a>, <a href="/visual-assets/environment/urban_photography/attribution.md" target="_blank" rel="noopener">${t('모델 출처','Model credits')}</a></small>`}
          <p class="street-notice" role="status" data-notice></p>
          ${paired?`<output class="street-alert" data-alert role="status" hidden>${iconSvg('drone',{size:16})}<span></span></output>`:''}
        </section>
        <aside class="street-dock" ${paired?`id="street-detections" popover aria-label="${objects}"`:''}>
          ${paired?'<canvas width="600" height="600" data-cameras hidden></canvas>':`<section><header><h2>${t('주변 카메라','Surround cameras')}</h2><span class="street-source">${t(sample||recorded?'기록 영상':'실시간 영상',sample||recorded?'Recorded':'Live')}</span></header>
            <button type="button" class="street-cameras" data-inspect aria-label="${t('카메라 확대','Inspect camera images')}"><canvas width="600" height="600" data-cameras aria-label="${t('기체 카메라 영상','Aircraft camera images')}"></canvas>
              <div class="street-lenses">${[t('상방','Up'),t('하방','Down'),t('좌측','Left'),t('우측','Right'),t('전방','Front'),t('후방','Rear')].map(n=>'<div><span>'+n+'</span></div>').join('')}</div>
            </button>
          </section>`}
          <section><header><h2>${objects}</h2><output data-total>0</output>${paired?`<button type="button" class="adt-btn adt-icon-btn adt-btn--quiet" data-close-objects title="${t('닫기','Close')}" aria-label="${t('객체 목록 닫기','Close object list')}">${iconSvg('close')}</button>`:''}</header>
            <ul class="street-objects"></ul><p class="street-empty" data-empty></p></section>
        </aside>
      </div>
      ${paired?'':`<footer class="street-instruments">
        <div><small>${t('비행 높이','Height above launch')}</small><strong data-height>—</strong></div>
        <div><small>${t('기체 방위','Aircraft heading')}</small><strong data-heading>—</strong></div>
        <div class="street-playback" hidden><button type="button" class="adt-btn adt-btn--s" data-play>${t('재생','Play')}</button>
          <input type="range" data-time aria-label="${t('관측 기록 시점','Observation time')}" min="0" step=".2" value="0">
          <output data-timecode></output></div>
      </footer>`}
      <dialog class="street-inspect" aria-label="${cameras}"><header><strong>${cameras}</strong>
        <label class="adt-check street-camera-boxes"><input type="checkbox" data-boxes><span>${t('검출 표시','Detection boxes')}</span></label>
        <button type="button" data-close aria-label="${t('닫기','Close')}" title="${t('닫기','Close')}">${iconSvg('close')}</button></header>
        <div class="street-camera-controls"><label>${t('보기','View')} <select class="adt-select adt-select--s" data-projection><option value="rig">${t('전체 카메라','All cameras')}</option><option value="native">${t('개별 원본','Individual camera')}</option><option value="perspective">${t('투시 확대','Perspective windows')}</option></select></label>
        <label data-lens-control>${t('카메라','Camera')} <select class="adt-select adt-select--s" data-lens>${[t('검출이 가장 많은 면','Most detections'),t('상방','Up'),t('하방','Down'),t('좌측','Left'),t('우측','Right'),t('전방','Front'),t('후방','Rear')].map((name,i)=>`<option value="${i-1}">${name}</option>`).join('')}</select></label>
        </div><div class="street-camera-stage"><div class="street-camera-image"><canvas width="768" height="768" data-inspected></canvas>
          <div class="street-camera-picks">${[4,5,2,3,0,1].map(i=>`<button type="button" data-camera-tile="${i}" title="${directions[i]}" aria-label="${directions[i]+' '+t('카메라 확대','camera detail')}"></button>`).join('')}</div>
        </div></div><output data-window-count></output></dialog>`;
    this.el=s=>host.querySelector(s);
    this.alertChip=this.el('[data-alert]');this.objectCount=this.el('[popovertarget=street-detections] span');
    this.el('[data-terrain]').onclick=e=>{
      const show=e.currentTarget.getAttribute('aria-pressed')!=='true';
      this.terrainEnabled=show;
      e.currentTarget.setAttribute('aria-pressed',String(show));
      this.resetTerrain();
      if(this.scene){this.scene.elevation.clear();this.scene.elevation.mesh.visible=show;this.scene.walls.clearStereo();this.scene.draw();}
    };
    const canvas=this.el('.street-world'),inspect=(u,v)=>{
      const spot=this.scene?.terrainAt(u,v),out=this.el('[data-ground-readout]');
      this.scene?.elevation.select(spot?.east,spot?.south);this.scene?.draw();
      out.hidden=!spot;if(!spot)return;
      out.textContent=this.text('선택 지면 ','Selected height ')+spot.height.toFixed(2)+' m'+
        (spot.slope==null?'':', '+this.text('경사 ','Slope ')+spot.slope.toFixed(1)+'°');
    };
    let pointer;
    canvas.addEventListener('pointerdown',e=>{pointer=[e.clientX,e.clientY];});
    canvas.addEventListener('pointerup',e=>{
      if(!pointer||Math.hypot(e.clientX-pointer[0],e.clientY-pointer[1])>4)return;
      const rect=canvas.getBoundingClientRect();inspect((e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height);
    });
    canvas.addEventListener('keydown',e=>{if(e.key==='Enter')inspect(.5,.5);});
    this.preview=this.el('[data-cameras]');this.ctx=this.preview.getContext('2d');
    this.inspector=this.el('.street-inspect');
    const redrawInspection=()=>this.showInspection(true);
    this.el('[data-boxes]').onchange=e=>{this.showBoxes=e.currentTarget.checked;redrawInspection();};
    // The camera window opens over the map inside the frame, not as a modal over a dimmed page (ADR
    // 20261211_ai_labs_one_frame), and Esc inside it closes it like the other windows.
    this.inspector.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();this.inspector.close();}});
    this.el('[data-open-rig]').onclick=()=>{this.inspector.show();redrawInspection();};
    this.cameraTiles=new Map([...host.querySelectorAll('[data-camera-tile]')].map(b=>[Number(b.dataset.cameraTile),b]));
    for(const button of this.cameraTiles.values())button.onclick=()=>{
      this.el('[data-projection]').value='native';this.el('[data-lens]').value=button.dataset.cameraTile;
      redrawInspection();this.el('[data-lens]').focus({preventScroll:true});
    };
    if(!paired)this.el('[data-inspect]').onclick=async()=>{
      this.inspector.show();redrawInspection();
      if(!this.perspectiveView){const {PedestrianView}=await import('./pedestrian_view.js');this.perspectiveView=new PedestrianView();redrawInspection();}
    };
    this.el('[data-close]').onclick=()=>this.inspector.close();
    this.el('[data-lens]').onchange=()=>{this.autoCamera=null;redrawInspection();};
    this.el('[data-projection]').onchange=async()=>{
      if(this.el('[data-projection]').value==='perspective'&&!this.perspectiveView){
        const {PedestrianView}=await import('./pedestrian_view.js');this.perspectiveView=new PedestrianView();
      }
      redrawInspection();
    };
    this.layer=this.el('.street-tags');this.compass=this.el('.street-compass i');
    this.windChip=this.el('[data-wind]');this.windArrow=this.el('[data-wind] svg');this.windFrom=0;
    this.showTrackLabels=false;
    this.el('[data-labels]').onclick=e=>{
      this.showTrackLabels=!this.showTrackLabels;
      e.currentTarget.setAttribute('aria-pressed',String(this.showTrackLabels));this.scene?.setObjectLabels(this.showTrackLabels);
    };
    this.list=this.el('.street-objects');this.rows=new Map();this.setObjects([],null);
    if(paired){
      const dock=this.el('#street-detections'),trigger=this.el('[popovertarget=street-detections]');
      dock.addEventListener('beforetoggle',e=>{
        this.listOpen=e.newState==='open';
        if(this.listOpen&&this.displayed)this.showObjects(this.displayed.tracks,this.displayed.pose);
      });
      this.el('[data-close-objects]').onclick=()=>{dock.hidePopover();trigger.focus({preventScroll:true});};
    }
    this.showLocator=!paired;
    this.el('[data-locator]').onclick=e=>{
      this.showLocator=!this.showLocator;e.currentTarget.setAttribute('aria-pressed',String(this.showLocator));
      this.refreshInstruments();
    };
    this.el('[data-motion-details]').onclick=e=>{
      const button=e.currentTarget,show=button.getAttribute('aria-pressed')!=='true';
      button.setAttribute('aria-pressed',String(show));this.scene?.setMotionDetails(show);
    };
    this.el('[data-walls]').onclick=e=>{
      const button=e.currentTarget,show=button.getAttribute('aria-pressed')!=='true';
      button.setAttribute('aria-pressed',String(show));
      this.scene?.showObservedBuildings(show);
    };
    this.el('[data-furniture]').onclick=e=>{const button=e.currentTarget,show=button.getAttribute('aria-pressed')!=='true';
      button.setAttribute('aria-pressed',String(show));this.scene?.showMappedFurniture(show);};
    for(const b of host.querySelectorAll('[data-mode]'))b.onclick=()=>{
      if(this.scene&&this.scene.mode!==b.dataset.mode)this.veil();
      this.mode=b.dataset.mode;
      this.scene?.setMode(this.mode);for(const v of host.querySelectorAll('[data-mode]'))v.setAttribute('aria-pressed',String(v===b));};
    for(const b of host.querySelectorAll('[data-zoom]'))b.onclick=()=>this.scene?.zoom(Number(b.dataset.zoom));
    this.el('[data-recenter]').onclick=()=>{this.veil();this.scene?.recenter();};
    this.look='model';
    for(const b of host.querySelectorAll('[data-look]'))b.onclick=()=>this.setLook(b.dataset.look);
  }
  // How the reconstruction looks is chosen here, inside the reality view: what the aircraft recognised as 3D models
  // on the map, or the same reconstruction painted as a photograph (실사화, photoreal_layer.js). `painter` says the
  // photograph can be had: the `student` the server has (its learned size and the sizes it paints), the largest
  // picture that can be drawn (`most`), and take(width, height), which gives the reconstruction drawn from the
  // recognition messages at this map's viewpoint as an ImageBitmap. The photograph lies over the
  // map's own picture and under its names and controls, which go on working: the viewpoint (`3D | 탑뷰`, drag,
  // zoom) is the map's, told with onView at every picture of it. onLook hears the look, onPhotoRate the
  // photograph's rate.
  offerPhotoreal(painter,look='model'){
    const looks=this.el('[data-looks]');
    if(!looks||!painter)return;
    this.painter=painter;looks.hidden=false;
    if(look==='photo')this.setLook('photo');
  }
  setLook(look){
    const photo=look==='photo'&&Boolean(this.painter);
    this.look=photo?'photo':'model';
    for(const b of this.host.querySelectorAll('[data-look]'))b.setAttribute('aria-pressed',String(b.dataset.look===this.look));
    if(photo)this.el('[data-look=photo]').removeAttribute('title');
    this.onLook?.(this.look);
    void this.showLook();
  }
  async showLook(){
    // Until the first photograph is in, the button says it is being made (the loading bar, street_view.css).
    this.el('[data-look=photo]')?.toggleAttribute('data-waiting',this.look==='photo'&&!(this.photoreal&&!this.photoreal.canvas.hidden));
    if(this.look==='photo'&&!this.photoreal&&this.scene){
      const {PhotorealLayer,groundWarp}=await import('./photoreal_layer.js');
      if(this.dead||this.photoreal)return;
      const world=this.el('.street-world');
      this.photoreal=new PhotorealLayer({doc:this.host.ownerDocument,student:this.painter.student,most:this.painter.most,
        aspect:()=>world.clientWidth/world.clientHeight,
        take:(width,height)=>this.painter.take(width,height),
        // Each photograph is moved on to where the map now looks, at every picture of the map (onDrawn).
        viewNow:()=>this.toldViewpoint??null,
        warp:shown=>groundWarp(shown,this.scene?.viewpoint()),
        // Each photograph comes in over the last in 80 ms, unless motion is to be reduced. Between photographs the
        // last one goes with the map, so fifteen a second look as smooth as twenty and cost the page a quarter less.
        fadeMs:this.host.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches?0:80,
        mostHz:PHOTO_HZ,leastHz:PHOTO_LEAST_HZ,mostUntilMs:PHOTO_MOST_UNTIL_MS,leastFromMs:PHOTO_LEAST_FROM_MS,
        // Under the map's own canvas, which over a photograph draws only its marks (the forecast path, the flown
        // path, the point under the aircraft) on a see-through picture.
        place:canvas=>world.before(canvas),
        onRate:(hz,ms)=>this.onPhotoRate?.(hz,ms),
        // The first photograph has come: the map's own picture fades away over it.
        onShown:()=>{this.el('[data-look=photo]')?.removeAttribute('data-waiting');this.veil();this.scene?.setPictureElsewhere(true);},
        onError:message=>{
          this.setLook('model');
          this.el('[data-look=photo]').title=this.text('실사화 중단: ','Photoreal stopped: ')+message;
        }});
    }
    const photo=this.look==='photo';
    // Back to 3D models: the photograph fades away over the map's own picture.
    if(!photo&&this.photoreal&&!this.photoreal.canvas.hidden)this.veil();
    this.photoreal?.set(photo);
    if(photo){this.toldView=null;this.tellView();}
    else this.scene?.setPictureElsewhere(false);
  }
  // A change of the whole picture (the look, the viewpoint) is not a cut: the picture as it was is laid over the
  // map and fades away over the new one (street_view.css `.street-veil`). With reduced motion there is none.
  veil(view=this.host.ownerDocument.defaultView){
    const world=this.el('.street-world'),veil=this.el('.street-veil');
    if(!this.scene||!veil||view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
    // The map is drawn again here: its picture can be read only in the task that drew it.
    this.scene.draw();
    const width=world.width,height=world.height;
    if(!width||!height)return;
    if(veil.width!==width||veil.height!==height){veil.width=width;veil.height=height;}
    const context=veil.getContext('2d'),photo=this.photoreal?.canvas;
    context.clearRect(0,0,width,height);
    if(photo&&!photo.hidden)context.drawImage(photo,0,0,width,height);
    context.drawImage(world,0,0,width,height);
    veil.classList.remove('street-veil-leaving');veil.hidden=false;
    // Its full picture is laid before it starts to fade.
    void veil.offsetWidth;
    veil.classList.add('street-veil-leaving');
    view?.clearTimeout(this.veilTimer);
    this.veilTimer=view?.setTimeout(()=>{veil.hidden=true;veil.classList.remove('street-veil-leaving');},260);
  }
  // Where the aircraft's own forecast puts it over the next seconds (flight_forecast.py), drawn as its path.
  setForecast(forecast){this.scene?.setForecast(forecast);}
  // The wind the flight is flown in ({speed_mps, from_deg}): an arrow the way it blows on the map, and its speed.
  setWind(wind){
    const speed=wind?.speed_mps,shown=Number.isFinite(speed)&&speed>=.5;
    if(this.windChip.hidden===shown)this.windChip.hidden=!shown;
    if(!shown)return;
    this.windFrom=wind.from_deg;
    const text=(Math.round(speed*10)/10)+' m/s';
    putText(this.windChip.lastElementChild,text);
    const name=this.text(windFrom(wind.from_deg,['북','북동','동','남동','남','남서','서','북서'])+'풍 ',
      'Wind from '+windFrom(wind.from_deg,['N','NE','E','SE','S','SW','W','NW'])+' ')+text;
    if(this.windChip.title!==name){this.windChip.title=name;this.windChip.setAttribute('aria-label',name);}
  }
  // GPS 끊김 시험 (visual_fix_link.js): once GPS is lost, where the down lens's pictures put the aircraft is a ring on
  // the map with how far that is from where it truly is (visual_fix_mark.js), and the map's corner says GPS is lost.
  // `fix` is null while GPS works.
  setVisualFix(fix){
    if(!fix&&!this.visualFixChip)return;
    const doc=this.host.ownerDocument;
    if(fix&&!this.visualFixChip){
      const chip=this.visualFixChip=doc.createElement('output');
      chip.className='street-gps';chip.setAttribute('role','status');chip.append(doc.createElement('i'),doc.createElement('span'));
      this.el('.street-map').append(chip);
    }
    const chip=this.visualFixChip;
    if(chip.hidden===Boolean(fix))chip.hidden=!fix;
    if(!fix){if(this.visualFixMark)this.visualFixMark.visible=false;if(this.visualFixTag)this.visualFixTag.hidden=true;return;}
    const seconds=Number.isFinite(fix.seconds)?Math.floor(fix.seconds):null;
    const state=fix.status==='unavailable'?this.text(', 영상 위치 불가',', no visual fix'):
      fix.status==='starting'||fix.status==='waiting'&&seconds==null?this.text(', 영상 위치 준비',', visual fix starting'):
      seconds!=null?' '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'';
    putText(chip.lastElementChild,this.text('GPS 끊김','GPS denied')+state);
    if(chip.dataset.status!==fix.status)chip.dataset.status=fix.status;
    const placed=Number.isFinite(fix.error_m)&&fix.status==='running';
    if(placed&&!this.visualFixMark&&this.scene&&!this.visualFixLoading){
      this.visualFixLoading=import('./visual_fix_mark.js').then(({VisualFixMark})=>{
        if(this.dead||!this.scene)return;
        const mark=this.visualFixMark=new VisualFixMark();
        const tag=this.visualFixTag=doc.createElement('span');tag.className='street-tag street-fix-tag';tag.dataset.kind='fix';
        this.layer.append(tag);mark.tag=tag;mark.camera=null;
        mark.setTheme(this.scene.markGround||'light');mark.setSize(this.scene.markSize||1);
        this.scene.layer.add(mark);this.scene.marks.push(mark);
        this.setVisualFix(this.visualFixShown);
      }).catch(()=>{}).finally(()=>{this.visualFixLoading=null;});
    }
    this.visualFixShown=fix;
    const mark=this.visualFixMark,tag=this.visualFixTag;
    if(!mark)return;
    mark.camera=this.scene.camera;mark.show(placed?fix:null,this.scene.pad);
    tag.hidden=!placed;
    if(placed){
      putText(tag,this.text('영상 위치 ','Visual fix ')+fix.error_m.toFixed(1)+' m');
      const title=this.text('영상으로 찾은 위치, 실제 위치와 ','Position from the down camera, ')+fix.error_m.toFixed(2)+
        this.text(' m 차이',' m from the true position');
      if(tag.title!==title)tag.title=title;
    }
  }
  // The map's viewpoint and the moment it shows, for the photograph drawn of the same reconstruction.
  tellView(){
    const view=this.scene?.viewpoint();
    if(!view)return;
    const time_s=this.paired?this.scene.presentedTime:this.observedPose?.time_s;
    const told=[...view.position,...view.target,view.fov_deg,view.aspect,time_s].map(value=>Number(value).toFixed(3)).join();
    if(told===this.toldView)return;
    this.toldView=told;
    this.toldViewpoint={...view,time_s:Number.isFinite(time_s)?time_s:null};
    this.onView?.(this.toldViewpoint);
  }
  async open(){
    this.active=true;
    if(this.scene||this.opening)return this.opening;
    this.mapError='';
    this.notice(this.text('지도를 불러오는 중','Loading the map'));
    this.opening=(async()=>{
      const signal=this.controller=new AbortController();
      const [mod,map,cfg,landmarks,photo]=await Promise.all([import('/visualization/drone_street_scene.js'),
        fetch('/api/v1/drone/urban/campus',{signal:signal.signal}).then(r=>{if(!r.ok)throw Error(this.text('지도 응답 ','Map response ')+r.status);return r.json();}),
        fetch('/api/v1/drone/config',{signal:signal.signal}).then(r=>{if(!r.ok)throw Error(this.text('기체 설정 응답 ','Aircraft configuration response ')+r.status);return r.json();}),
        import('/visualization/campus_street_landmarks.js'),
        fetch('/visual-assets/environment/urban_photography/campus_street_survey.json',{signal:signal.signal})
          .then(async r=>{
            if(!r.ok)return null;
            const {zoom,origin_px,crosswalks,forecourt_stone}=await r.json();
            return {zoom,origin_px,crosswalks,forecourt_stone};
          }).catch(()=>null)]);
      if(this.dead)return;
      this.catalog=map;this.anchorFor=mod.mapAnchor;
      this.landmarks=new landmarks.StreetLandmarkSurvey(map.site);
      this.registration=new mod.StreetRegistration(map.site);
      this.filter=new mod.StreetTrackFilter();this.bracket=mod.bracket;this.refine=mod.refineStreetFrame;
      this.locator=new mod.StreetLocator(this.el('.street-locator'),map.site);
      const doc=this.host.ownerDocument;
      this.scene=new mod.DroneStreetScene(this.el('.street-world'),(tags,bearing)=>this.placeLabels(tags,bearing),currentTheme(doc));
      this.scene.followHeading=Boolean(this.manualPilot);
      // As a photograph (실사화): the map's own picture is left undrawn once a photograph lies over it, and the
      // photograph is asked for from wherever the map now looks.
      this.scene.onDrawn=()=>{
        const photo=this.look==='photo';
        this.scene.pictureElsewhere=photo&&Boolean(this.photoreal&&!this.photoreal.canvas.hidden);
        if(photo){this.tellView();this.photoreal?.drawn();}
      };
      if(this.look==='photo')void this.showLook();
      this.themeObserver=new MutationObserver(()=>{
        this.scene.setTheme(currentTheme(doc));if(this.showLocator)this.refreshInstruments();
      });
      this.themeObserver.observe(doc.documentElement,{attributes:true,attributeFilter:['data-theme']});
      this.scene.setMotionDetails(this.el('[data-motion-details]').getAttribute('aria-pressed')==='true');
      this.scene.setObjectLabels(this.showTrackLabels);
      this.scene.elevation.mesh.visible=this.terrainEnabled;
      this.scene.setMap(map.site,this.landmarks,photo);this.scene.setMode(this.mode);
      this.scene.showObservedBuildings(this.el('[data-walls]').getAttribute('aria-pressed')==='true');
      this.scene.showMappedFurniture(this.el('[data-furniture]').getAttribute('aria-pressed')==='true');
      const aircraft=cfg.models.find(m=>m.id==='camera');
      if(aircraft)void this.scene.loadAircraft(aircraft.model_url).catch(()=>{});
      this.notice(this.text('기체 위치 수신 대기','Waiting for an aircraft position'));
      if(this.pose)this.position(this.pose,this.course);
      if(this.observedPose)this.setObjects(this.last,this.observedPose);
    })().catch(error=>{
      if(this.dead)return;
      this.mapError=this.text('지도를 열 수 없습니다. ','Map unavailable. ')+error.message;
      this.notice(this.mapError,true);
    }).finally(()=>{this.opening=null;});
    return this.opening;
  }
  notice(message,error=false){
    const p=this.el('[data-notice]'),value=this.mapError||message;
    putText(p,value);p.toggleAttribute('data-error',Boolean(this.mapError)||error);p.hidden=!value;
  }
  observeTerrain(image,pose,mask){
    if(!this.terrainEnabled||this.sample||!this.scene||!image||mask?.length!==128*128||
        !['gnss_imu_compass','calibrated_simulation_pose'].includes(pose.navigation_source))return;
    if(pose.time_s<this.terrainCapture){this.resetTerrain();this.scene.elevation.clear();}
    if(this.terrainPending||pose.time_s-(this.terrainCapture??-Infinity)<.23||performance.now()<(this.terrainRetry??0))return;
    const coords=[pose.east_m,pose.height_m,pose.north_m,pose.heading_deg,pose.pitch_deg,pose.roll_deg,pose.time_s];
    if(!coords.every(Number.isFinite)||pose.rig?.mounts?.length!==4)return;
    if(!this.terrainWorker){
      const worker=this.terrainWorker=new Worker(workspaceUrl(new URL('./terrain_stereo_worker.js',import.meta.url)),{type:'module'});
      worker.onmessage=({data})=>{
        if(this.terrainWorker!==worker)return;
        if(data.error){this.terrainFailure(data.error);return;}
        this.terrainRetry=0;
        this.terrainQueue.push(data);
        if(!this.paired||data.time<=this.scene.presentedTime)this.presentTerrain(this.paired?this.scene.presentedTime:data.time);
      };
      worker.onerror=()=>{if(this.terrainWorker===worker){this.resetTerrain();this.terrainFailure('worker');}};
    }
    this.terrainCapture=pose.time_s;this.terrainPending=true;
    const epoch=this.terrainGeneration;
    createImageBitmap(image,0,0,image.width,image.width).then(bitmap=>{
      if(epoch!==this.terrainGeneration){bitmap.close();return;}
      this.terrainWorker.postMessage({bitmap,pose:coords,rig:pose.rig,mask},[bitmap]);
    }).catch(()=>{if(epoch===this.terrainGeneration)this.terrainFailure('image');})
      .finally(()=>{if(epoch===this.terrainGeneration)this.terrainPending=false;});
  }
  terrainFailure(reason){
    this.terrainRetry=performance.now()+3500;
    this.el('[data-terrain-status]').textContent=reason==='503'?this.text('모델 설치 필요','Model unavailable'):
      this.text('관측 재연결 중','Reconnecting');
  }
  presentTerrain(time){
    while(this.terrainQueue.length&&this.terrainQueue[0].time<=time){
      const r=this.terrainQueue.shift(),grid=this.scene.elevation;
      if(!grid.add(r))continue;
      if(!grid.marker.visible)this.el('[data-ground-readout]').hidden=true;
      const [e,z]=r.position;
      for(const [x,y,s,ex,es,height] of grid.measuredWalls){
        this.scene.walls.face({start:[x,y,s],end:[ex,y,es],height,source:'wall_parallax',terrainStereo:true},
          {time_s:r.time,east_m:e,north_m:-z});
      }
      const now=performance.now();
      this.terrainTimes=this.terrainTimes.filter(t=>now-t<5000);
      if(grid.accepted||r.walls.length)this.terrainTimes.push(now);
      const hz=this.terrainTimes.length>1?(this.terrainTimes.length-1)*1000/(now-this.terrainTimes[0]):0;
      this.el('[data-terrain-status]').textContent=Math.round(grid.area)+' m²'+(hz?', '+hz.toFixed(1)+' Hz':'');
      this.scene.draw();
    }
  }
  resetTerrain(){
    this.terrainGeneration++;this.terrainWorker?.terminate();this.terrainWorker=null;
    this.terrainPending=false;this.terrainRetry=0;this.terrainCapture=undefined;
    this.terrainQueue.length=0;this.terrainTimes.length=0;
    this.el('[data-ground-readout]').hidden=true;
    this.el('[data-terrain-status]').textContent=this.terrainEnabled?this.text('영상 대기','Waiting for images'):this.text('꺼짐','Off');
  }
  landmarksFor(pose){
    if(!this.active||!this.landmarks)return [];
    const base=this.anchorFor(this.catalog,pose.reference,this.course);
    const offset=this.registration.offset(pose.time_s);
    return this.landmarks.nearby(base&&offset?[base[0]+offset.n,base[1]+offset.e]:base,pose);
  }
  releasePictures(){
    const images=new Set([this.inspectionPhoto,this.displayed?.preview,this.recycledPreview,...this.exposures.map(f=>f.preview)]);
    for(const image of images)image?.close?.();
    for(const frame of this.exposures)frame.landingPhoto?.bitmap.close();
    this.inspectionPhoto=this.pictureDetail=this.displayed=this.recycledPreview=this.lastHud=null;
    this.exposures.length=0;
  }
  retirePicture(frame){
    if(frame?.landingPhoto){frame.landingPhoto.bitmap.close();frame.landingPhoto=null;}
    if(!frame?.preview)return;
    if(frame.preview.close)frame.preview.close();
    else if(!frame.preview.readBitmap)this.recycledPreview=frame.preview;
    frame.preview=null;
  }
  inferenceError(message){
    // A failed request has no observation. Keep the last timestamp, imagery
    // and track history until a fresh exposure or an explicit session reset.
    this.opticalError=this.text('카메라 인식 지연: ','Camera inference delayed: ')+message;
    this.el('[data-empty]').textContent=this.opticalError;
    this.notice(this.opticalError,true);
  }
  position(pose,course=null,paint=true){
    if(!this.active||!pose)return;
    if(![pose.north_m,pose.east_m,pose.height_m,pose.heading_deg].every(Number.isFinite)){
      this.reset();this.notice(this.text('GNSS와 관성 자세 정렬 대기','Waiting for a navigation fix'));return;
    }
    this.pose=pose;this.course=course;if(!this.scene)return;
    const base=this.anchorFor(this.catalog,pose.reference,course);
    if(this.baseAnchor?.join(',')!==base?.join(','))this.registration.reset();
    this.baseAnchor=base;
    const offset=this.registration.offset(pose.time_s);
    this.anchor=base&&offset?[base[0]+offset.n,base[1]+offset.e]:base;
    if(this.paired)return;
    if(paint)this.scene.position(pose,this.anchor);
    this.instruments(pose,this.anchor,offset);
  }
  refreshInstruments(){
    const pose=this.paired?this.scene?.presentedPose:this.pose;
    if(pose&&this.locator)this.instruments(pose,this.paired?this.scene.presentedAnchor:this.anchor,this.displayed?.corrected??this.registration?.offset(pose.time_s));
  }
  instruments(pose,anchor,offset){
    if(!this.paired){
      this.el('[data-nav]').textContent=this.sample?this.text('기록된 카메라 위치','Recorded camera pose'):
        (offset?this.text('모의 GNSS, IMU, 지자기와 건물 보정','Sim GNSS, IMU, compass and map fix'):
          pose.navigation_source?this.text('모의 GNSS, IMU, 지자기','Sim GNSS, IMU and compass'):this.text('기록 위치','Recorded position'));
      this.el('[data-height]').textContent=pose.height_m.toFixed(1)+' m';
      this.el('[data-heading]').textContent=fmtHeading(pose.heading_deg);
    }
    const fix=this.el('[data-coords]');
    this.locator.canvas.hidden=!anchor||!this.showLocator;
    if(anchor){
      if(this.showLocator)this.locator.draw(anchor[1]+pose.east_m,anchor[0]+pose.north_m,pose.heading_deg,this.scene.theme);
      const o=this.catalog.site.origin,rad=Math.PI/180;
      const lat=o.latitude+(anchor[0]+pose.north_m)/6371000/rad;
      const lon=o.longitude+(anchor[1]+pose.east_m)/6371000/rad/Math.cos(o.latitude*rad);
      fix.textContent=lat.toFixed(5)+'° N   '+lon.toFixed(5)+'° E';
    }else fix.textContent='';
    this.notice(this.opticalError??'',Boolean(this.opticalError));
  }
  chooseCamera(available,counts,time){
    const previous=this.autoCamera;
    const current=previous&&available.includes(previous.lens)?previous.lens:available[0];
    const best=available.reduce((pick,lens)=>counts[lens]>counts[pick]?lens:pick,current);
    if(!previous||!available.includes(previous.lens)||time<previous.since)
      this.autoCamera={lens:best,candidate:best,since:time};
    else if(previous.candidate!==best){previous.candidate=best;previous.since=time;}
    else if(time-previous.since>=.65)previous.lens=best;
    return this.autoCamera.lens;
  }
  async showInspection(viewChanged=false){
    if(!this.inspector.open||this.dead)return;
    const frame=this.displayed;
    const image=frame?.preview??this.inspectionPhoto??this.preview;
    const canvas=this.el('[data-inspected]');
    if(!image.readBitmap){
      this.inspectPicture(image,frame?.detail??this.pictureDetail);
      canvas.style.visibility='';this.inspectionPainted=true;
      return;
    }
    if(viewChanged)this.inspectionPainted=false;
    // Swap the photograph and its annotations together. Between exposures
    // the canvas can keep the previous completed view without a blank flash.
    if(!this.inspectionPainted){
      canvas.style.visibility='hidden';
      putText(this.el('[data-window-count]'),this.text('카메라 원본을 여는 중','Opening camera image'));
    }
    if(this.inspectingPhoto)return;
    this.inspectingPhoto=image;
    try{
      const bitmap=await image.readBitmap();
      if(this.dead||this.displayed!==frame||frame.preview!==image){bitmap.close();return;}
      // Retain the exact displayed exposure for reopening or changing lenses
      // while paused. Read the current lens and box settings at draw time.
      frame.preview=bitmap;
      if(this.inspector.open)void this.showInspection();
    }catch{
      if(this.inspector.open&&!this.dead&&this.displayed===frame){
        this.el('[data-window-count]').textContent=this.text('사진을 읽을 수 없습니다.','Camera image unavailable.');
      }
    }finally{
      this.inspectingPhoto=null;
      const next=this.displayed?.preview;
      if(next?.readBitmap&&next!==image)void this.showInspection();
    }
  }
  inspectPicture(image,detail){
    if(!this.inspector.open)return;
    const people=detail?.people??[],lensControl=this.el('[data-lens]');
    const canvas=this.el('[data-inspected]'),names=this.text(['상방','하방','좌측','우측','전방','후방'],['Up','Down','Left','Right','Front','Rear']);
    const projection=this.el('[data-projection]');
    if(detail?.wide&&projection.value==='perspective')projection.value='native';
    const mode=projection.value,perspective=mode==='perspective';
    this.inspector.classList.toggle('rig-overview',mode==='rig');
    this.el('[data-projection] option[value="perspective"]').hidden=Boolean(detail?.wide);
    const pose=this.displayed?.pose??this.observedPose,rig=pose?.rig;
    const six=image.height>=1.5*image.width,available=six?[4,5,2,3,0,1]:[0,1,2,3];
    if(!this.lensReady||Number(lensControl.value)>=4&&!six){
      lensControl.value=String(available[0]);this.lensReady=true;
    }
    const rigLayout=six?'six':'four';
    if(this.inspector.dataset.rig!==rigLayout){
      this.inspector.dataset.rig=rigLayout;
      const tiles=this.el('.street-camera-picks');
      for(const lens of available)tiles.append(this.cameraTiles.get(lens));
    }
    for(const opt of this.el('[data-lens]').options)if(Number(opt.value)>=4)opt.disabled=!six;
    if(mode==='rig'){
      this.inspector.style.setProperty('--picture-aspect',six?'1.5':'1');
      this.el('[data-lens-control]').hidden=true;
      const tile=256,cols=six?3:2,side=image.width/2;
      if(canvas.width!==cols*tile||canvas.height!==2*tile){canvas.width=cols*tile;canvas.height=2*tile;}
      const ctx=canvas.getContext('2d');ctx.font='bold 15px sans-serif';
      for(const [i,cam] of available.entries()){
        const x=i%cols*tile,y=Math.floor(i/cols)*tile;
        const source=nativeCameraTile(image,cam);
        ctx.drawImage(image,source%2*side,Math.floor(source/2)*side,side,side,x,y,tile,tile);
        if(detail?.wide&&this.showBoxes){
          ctx.save();ctx.beginPath();ctx.rect(x,y,tile,tile);ctx.clip();ctx.font='bold 11px sans-serif';
          for(const [lens,kind,,l,t,r,b] of detail.native??[]){
            if(lens!==cam)continue;
            const scale=tile/640,left=x+l*scale,top=y+t*scale,width=(r-l)*scale,height=(b-t)*scale;
            ctx.strokeStyle=kind===11?'#ffcc4d':kind===12?'#87cfff':kind===3?'#f4a798':'#8de2b8';
            ctx.lineWidth=kind===11?2:1;ctx.strokeRect(left,top,width,height);
            if(kind===11||kind===12){
              const name=this.labels[kind],textWidth=ctx.measureText(name).width+6;
              const tx=Math.min(left,x+tile-textWidth),ty=Math.max(y+26,top-14);
              ctx.fillStyle='#182328';ctx.fillRect(tx,ty,textWidth,14);ctx.fillStyle=ctx.strokeStyle;ctx.fillText(name,tx+3,ty+11);
            }
          }
          ctx.restore();
        }
        const fov=cam>=4?rig?.axial_mounts?.[cam-4]?.hfov_deg:rig?.lateral_mounts?.[cam-2]?.hfov_deg??rig?.vertical_mounts?.[cam]?.hfov_deg??rig?.hfov_deg;
        const label=fov?names[cam]+' '+fov+'°':names[cam];
        ctx.fillStyle='rgba(12,24,29,.85)';ctx.fillRect(x,y,ctx.measureText(label).width+15,25);
        ctx.fillStyle='#fff';ctx.fillText(label,x+6,y+18);
      }
      putText(this.el('[data-window-count]'),side+' × '+side+' px');
      return;
    }
    const rendered=perspective&&this.perspectiveView?.draw(canvas,image,detail,pose?.rig,Boolean(this.showBoxes));
    this.el('[data-lens-control]').hidden=Boolean(rendered);
    if(rendered){
      this.inspector.style.setProperty('--picture-aspect',String(canvas.width/canvas.height));
      this.el('[data-window-count]').textContent=detail.views.map((view,i)=>{
        const h=this.perspectiveView.bearing(view,pose);
        return names[view[0]]+(h===null?'':' '+this.text('방위 ','heading ')+h+'°')+', '+
          detail.outlines.filter(o=>o[0]===i).length+this.text('명',' people');
      }).join('  /  ');
      return;
    }
    const outlines=people.map(([cam,,l,t,r,b],i)=>({cam,l,t,r,b,i,far:false}));
    const nearby=new Set(detail?.nearby??[]);
    detail?.distant?.forEach(([cam,label,,l,t,r,b],i)=>outlines.push({cam,label,l,t,r,b,i:people.length+i,far:!nearby.has(i)}));
    detail?.dogs?.forEach(([cam,label,q,l,t,r,b])=>outlines.push({cam,label,l,t,r,b,confidence:q/255}));
    detail?.native?.forEach(([cam,label,q,l,t,r,b])=>outlines.push({cam:nativeCameraTile(image,cam),label,l,t,r,b,confidence:q/255}));
    let cam=Number(lensControl.value);
    if(!available.includes(cam)){
      const counts=Array(available.length).fill(0);
      for(const lens of available)counts[lens]=outlines.filter(row=>row.cam===nativeCameraTile(image,lens)).length;
      cam=this.chooseCamera(available,counts,pose?.time_s??performance.now()/1000);
    }
    if(canvas.width!==768||canvas.height!==768)canvas.width=canvas.height=768;
    this.inspector.style.setProperty('--picture-aspect','1');
    const ctx=canvas.getContext('2d'),side=canvas.width,n=image.width/2;
    const source=nativeCameraTile(image,cam);
    ctx.drawImage(image,source%2*n,Math.floor(source/2)*n,n,n,0,0,side,side);
    if(!this.showBoxes){
      putText(this.el('[data-window-count]'),names[cam]+'　'+n+' × '+n+' px');return;
    }
    ctx.lineWidth=2;ctx.font='bold 18px sans-serif';let number=0,distant=0;
    for(const row of outlines){
      const {l,t,r,b,i,far,label}=row;
      if(row.cam!==source)continue;
      const x=l/640*side,y=t/640*side;
      ctx.strokeStyle=detail?.wide&&label===11?'#ffcc4d':detail?.wide&&label===12?'#87cfff':far?'#ffce76':'#73ffe1';ctx.strokeRect(x,y,(r-l)/640*side,(b-t)/640*side);
      const id=row.confidence!=null?this.labels[label]+' '+Math.round(100*row.confidence)+'%':
        (label?this.labels[label]+' ':'')+String(detail.identities?.[i]??'');number++;
      if(far)distant++;
      ctx.fillStyle='#163f42';ctx.fillRect(x,Math.max(0,y-20),ctx.measureText(id).width+6,20);
      ctx.fillStyle='white';ctx.fillText(id,x+3,Math.max(16,y-4));
    }
    const name=names[cam];
    this.el('[data-window-count]').textContent=(perspective?(rig?.vertical_mounts?this.text('광각 원본 ','Native wide-angle '):this.text('어안 원본 ','Native fisheye ')):'')+name+', '+
      (detail?.wide?this.text('검출 상자 '+number+'개','Detection boxes '+number):
        this.text('검출 상자 '+number+'개, 원거리 창 '+distant+'개','Detection boxes '+number+', horizon windows '+distant));
  }
  picture(image,detail=null,retainImage=false){
    if(!this.active||!image)return;
    const six=image.height>=1.5*image.width;
    const cameraButton=this.el('[data-open-rig]');
    if(this.paired){
      if(cameraButton.disabled){cameraButton.disabled=false;cameraButton.title=this.text('카메라','Cameras');}
    }else{
      cameraButton.hidden=!six;
      this.preview.parentElement.classList.toggle('six-cameras',six);
    }
    const previewHeight=six?this.preview.width*1.5:this.preview.width;
    if(this.preview.height!==previewHeight)this.preview.height=previewHeight;
    if(detail?.people?.length||detail?.distant?.length){
      const identities=[];
      for(const t of this.last)if(!t.age)for(const i of t.perspectiveRows??[]){
        const id=this.filter?.visibility.displayId(t.id)??t.id;
        identities[i]=identities[i]===undefined||identities[i]===id?id:null;
      }
      detail={...detail,identities};
    }
    const frame=this.exposures.at(-1);
    if(this.paired&&frame){
      const spare=this.recycledPreview;this.recycledPreview=null;frame.detail=detail;
      // The worker is finished reading this exposure. Return an expired exposure
      // to the producer and keep the exact displayed image available even while paused.
      if(retainImage){frame.preview=image;return {recycle:spare};}
      frame.preview=spare??document.createElement('canvas');
      const side=Math.min(1536,image.width);
      const height=Math.round(side*image.height/image.width);
      if(frame.preview.width!==side||frame.preview.height!==height){frame.preview.width=side;frame.preview.height=height;}
      frame.preview.getContext('2d').drawImage(image,0,0,side,height);
    }else{
      drawPhysicalCameras(this.ctx,image,this.preview.width,this.preview.height);this.pictureDetail=detail;
      this.inspectPicture(image,detail);
      if(retainImage){const spare=this.inspectionPhoto;this.inspectionPhoto=image;return {recycle:spare};}
      this.inspectionPhoto=null;
    }
  }
  setObjects(tracks,pose){
    if(pose&&this.opticalError){this.opticalError=null;this.notice('');}
    this.last=tracks;this.observedPose=pose;
    let display=tracks;
    if(this.active&&pose&&this.scene){
      const associations=this.registration.update(pose,tracks,this.baseAnchor);
      const names=new Map(associations.map(m=>[m.id,m.edge.building]));
      // Several camera patches on the same registered building are one map object.
      const buildings=new Map();
      display=[];
      for(const t of tracks){
        const b=names.get(t.id);
        if(!b){display.push(t);continue;}
        const existing=buildings.get(b.id);
        if(existing){
          existing.observedWalls.push(...(t.observedWalls??[]));
        }else{
          const entry={...t,building:b.id,mapKey:'building/'+b.id,name:this.text(b.label,b.label_en),
            observedWalls:[...(t.observedWalls??[])]};
          buildings.set(b.id,entry);display.push(entry);
        }
      }
      this.position(pose,this.course,Boolean(this.sample));
      if(this.anchor)display=display.map(t=>t.siteNE?{...t,world:[t.siteNE[1]-this.anchor[1],t.world[1],this.anchor[0]-t.siteNE[0]]}:t);
      // A fused track (traffic_fusion.js) is drawn as it is answered; the display filter is for the others.
      if(!this.sample){
        const fused=display.filter(t=>t.fused);
        display=this.filter.observe(fused.length?display.filter(t=>!t.fused):display,pose,p=>this.scene.walls.occludes(pose,p,this.anchor));
        if(fused.length)display=[...display,...fused];
      }
      if(this.paired||!this.sample){
        const observed=new Map(display.map(t=>[t.mapKey??t.id,t]));
        const frame={time_s:pose.time_s,pose,anchor:this.anchor,corrected:Boolean(this.registration.offset(pose.time_s)),tracks:display,byKey:observed,observed};
        if(!this.paired){
          this.scene.present(frame,frame,0,pose.time_s);
          this.showObjects(display,pose);return;
        }
        if(this.exposures.at(-1)?.time_s===pose.time_s){
          const replaced=this.exposures.pop();
          if(replaced!==this.displayed)this.retirePicture(replaced);
        }
        const before=this.exposures.at(-2),middle=this.exposures.at(-1);
        // An endpoint already used for a visible interpolation must stay fixed.
        if(before&&middle&&(this.scene.presentedTime??-Infinity)<=before.time_s)this.refine(before,middle,frame);
        this.exposures.push(frame);
        while(this.exposures.length>2&&this.exposures[1].time_s<pose.time_s-3){
          const expired=this.exposures.shift();if(expired!==this.displayed)this.retirePicture(expired);
        }
        return;
      }
      this.scene.objects(display,pose);
    }else if(this.active)this.scene?.objects([],this.pose);
    this.showObjects(display,pose);
  }
  recordLanding(report,photo){
    const exposure=this.exposures.at(-1);
    if(!exposure||exposure.time_s!==report.pose.time_s)return false;
    exposure.landing=report;
    if(photo?.bitmap)exposure.landingPhoto={bitmap:photo.bitmap,sequence:photo.sequence};
    return true;
  }
  landingGuide(report,state){
    const phase=state?.phase,route=state?.route_phase??phase;
    if(!['approach','approach_high','ready','aligning','descending','holding','landed'].includes(route))return null;
    const course=this.landingCourse,plan=course?.landing;
    const final=phase==='descending'||phase==='landed';
    const target=final?state.target??report.target:report.target;
    const hover=plan?.approach_height_m??course?.cruise_height_m;
    if(target&&Number.isFinite(target.north_m)&&Number.isFinite(target.east_m)){
      const {north_m,east_m,source}=target;
      return {north_m,east_m,source,verified:true,...(!final&&Number.isFinite(hover)?{hover_height_m:hover}:{})};
    }
    const waypoint=plan?.visual_hold??plan?.area;
    if(!waypoint||final)return null;
    const {north_m,east_m}=waypoint,altitude=waypoint.altitude_m??hover;
    return {north_m,east_m,hover_height_m:altitude,verified:false};
  }
  // Flown by hand, the map keeps the aircraft's nose up the screen: that is what the pilot steers by.
  setPilot(manual){
    if(this.manualPilot===manual)return;
    this.manualPilot=manual;
    if(this.scene)this.scene.followHeading=manual;
  }
  present(time,landingState=null,landingStale=false,lead=null,advance=null){
    if(!this.active||!this.scene||!this.exposures.length)return;
    this.scene.egoLead=lead;this.scene.egoAdvance=advance;
    const {a,b,f}=this.bracket(this.exposures,time);
    if(this.landingOverlay&&a.landing){
      const photo=this.exposures.findLast(frame=>frame.time_s<=a.time_s&&frame.landingPhoto);
      if(photo){
        const {bitmap,sequence}=photo.landingPhoto;
        photo.landingPhoto=null;
        this.landingOverlay.photo(bitmap,sequence);
      }
      const phase=landingState?.phase,routePhase=landingState?.route_phase;
      const terminal=phase==='landed'||phase==='aborted',nativeTarget=landingState?.target;
      if(this.landingPresented!==a.landing||this.landingPhase!==phase||this.landingRoutePhase!==routePhase||
        this.landingStale!==landingStale||this.landingNativeTarget!==nativeTarget||
        this.landingCameraLive!==landingState?.cameraLive){
        this.landingPresented=a.landing;this.landingPhase=phase;this.landingStale=landingStale;
        this.landingRoutePhase=routePhase;this.landingNativeTarget=nativeTarget;this.landingCameraLive=landingState?.cameraLive;
        const stale=!terminal&&(landingStale||a.landing.stale);
        const guide=phase==='aborted'?null:this.landingGuide(a.landing,landingState);
        this.scene.landingGuideVisible=Boolean(guide&&!stale&&!terminal);
        this.landingOverlay.present({...a.landing,phase,stale,armed:!terminal&&a.landing.armed,hold:!terminal&&a.landing.hold,
          guide,cameraLive:landingState?.cameraLive,
          target:phase==='aborted'?null:a.landing.target,
          selectable:!terminal&&!landingStale,can_arm:!stale&&Boolean(a.landing.target)&&(phase==='ready'||phase==='holding'),
          threats:landingStale||terminal?[]:a.landing.threats},this.scene);
      }
    }
    this.scene.present(a,b,f,time,this.exposures);
    this.presentTerrain(time);
    const refresh=time-(this.lastHud??-Infinity)>=.18;
    if(refresh){
      this.instruments(this.scene.presentedPose,this.scene.presentedAnchor,a.corrected);this.lastHud=time;
      this.showProximity(a.tracks,this.scene.presentedPose);
    }
    if(a!==this.displayed){
      // The paired clock advances monotonically. Reuse the last photograph
      // when both panes have moved on, even while its track history stays live.
      if(this.displayed?.preview&&a.time_s>this.displayed.time_s){
        this.retirePicture(this.displayed);
      }
      for(const exposure of this.exposures){
        if(exposure.time_s>=a.time_s)break;
        this.retirePicture(exposure);
      }
      this.displayed=a;
    }
    if(refresh&&this.listOpen&&a!==this.lastHudExposure){
      this.lastHudExposure=a;
      this.showObjects(a.tracks,a.pose);
    }
    if(a.preview&&this.inspector.open&&a!==this.inspectedExposure){
      this.inspectedExposure=a;void this.showInspection();
    }
  }
  // Other aircraft near this one or closing on it. A flier's distance comes from its apparent size in one lens
  // and is poor, so the limits are generous: within 12 m, or passing within 6 m in the next four seconds, is near;
  // within 6 m, or passing within 4 m in the next two and a half, is close. Where this aircraft will be is its own
  // forecast (a turn or a stop in hand counts), else its motion carried on; the other is carried on as it moves.
  proximity(tracks,pose){
    const found=new Map();
    if(!pose)return found;
    const own=pose.forecast_motion,drift=own?[own.east??0,own.up??0,-(own.north??0)]:[0,0,0];
    const eye=[pose.east_m,pose.height_m,-pose.north_m],way=ownWay(this.scene?.forecast,pose);
    for(const t of tracks){
      if(!t.fused||t.label!==13||(t.displayAlpha??1)<.5)continue;
      const d=t.world.map((value,i)=>value-eye[i]),v=t.velocity.map((value,i)=>value-drift[i]);
      const range=Math.hypot(...d),along=d[0]*v[0]+d[1]*v[1]+d[2]*v[2],speed=v[0]*v[0]+v[1]*v[1]+v[2]*v[2];
      let when=speed>.04?Math.max(0,Math.min(6,-along/speed)):0;
      let miss=Math.hypot(d[0]+when*v[0],d[1]+when*v[1],d[2]+when*v[2]);
      if(way){
        // Along the forecast, every quarter second of the five ahead.
        miss=range;when=0;
        for(let seconds=.25;seconds<=5;seconds+=.25){
          const mine=way(seconds),apart=Math.hypot(d[0]+seconds*t.velocity[0]-mine[0],d[1]+seconds*t.velocity[1]-mine[1],d[2]+seconds*t.velocity[2]-mine[2]);
          if(apart<miss){miss=apart;when=seconds;}
        }
      }
      const level=range<6||miss<4&&when<2.5?'close':range<12||miss<6&&when<4?'near':null;
      if(level)found.set(t.mapKey??t.id,{level,range,closing:-along/Math.max(range,.1)});
    }
    return found;
  }
  showProximity(tracks,pose){
    const chip=this.alertChip;
    if(!chip)return;
    this.alerts=this.proximity(tracks,pose);
    if(this.scene)this.scene.alertKeys=this.alerts.size?new Set(this.alerts.keys()):null;
    // The one that matters most: the closest of the close ones, otherwise the closest of the near ones.
    let worst=null;
    for(const alert of this.alerts.values()){
      if(!worst||(alert.level===worst.level?alert.range<worst.range:alert.level==='close'))worst=alert;
    }
    // The forecast ends at a building: the command in hand strikes it in so many seconds. That comes first.
    const hazard=this.scene?.forecast?.hazard;
    chip.hidden=!worst&&!hazard;
    if(hazard){
      if(chip.dataset.level!=='close')chip.dataset.level='close';
      putText(chip.lastElementChild,this.text('건물 충돌 예상 ','Building ahead in ')+hazard.seconds.toFixed(1)+this.text('초',' s'));
    }else if(worst){
      if(chip.dataset.level!==worst.level)chip.dataset.level=worst.level;
      putText(chip.lastElementChild,this.text('근접 드론 ','Drone nearby ')+worst.range.toFixed(0)+' m'+
        (worst.closing>.5?this.text(', 접근 ',', closing ')+worst.closing.toFixed(1)+' m/s':''));
    }
    const count=this.objectCount;
    if(count){
      // Road users and fliers drawn on the map now (trees, buildings and lamps are the map's own).
      const drawn=tracks.filter(t=>this.labels[t.label]&&t.label!==4&&t.label!==5&&t.label!==8&&(t.fused?(t.displayAlpha??1)>=.5:!t.age)).length;
      putText(count,this.text('객체 ','Objects ')+drawn);
    }
  }
  showObjects(display,pose){
    const shown=display.filter(t=>(!t.age||t.coasting||t.remembered)&&this.labels[t.label]&&t.world?.length===3&&t.world.every(Number.isFinite));
    const distance=t=>{const [x,y,z]=t.bodyWorld??t.world;return Math.hypot(x-pose.east_m,y-pose.height_m,z+pose.north_m);};
    const present=new Set(shown.map(t=>t.mapKey??t.id));
    for(const [key,row] of this.rows)if(!present.has(key)){row.li.remove();this.rows.delete(key);}
    const current=shown.filter(t=>!t.age&&!t.coasting&&!t.remembered);
    putText(this.el('[data-total]'),String(current.length));
    putText(this.el('[data-empty]'),shown.length?'':this.text('관측 객체 없음','No detections'));
    for(const t of shown){
      const key=t.mapKey??t.id,d=distance(t);
      let row=this.rows.get(key);
      if(!row){
        const li=document.createElement('li'),dot=document.createElement('i'),copy=document.createElement('span');
        const kind=document.createElement('strong'),detail=document.createElement('small'),measure=document.createElement('b');
        copy.append(kind,detail);li.append(dot,copy,measure);
        row={li,dot,kind,detail,measure,band:Math.round(d)};this.rows.set(key,row);
      }
      if(Math.abs(d-row.band)>1)row.band=Math.round(d);
      const {li,dot,kind,detail,measure}=row;
      li.dataset.track=String(t.id);li.dataset.label=String(t.label);li.dataset.motion=t.motion??'unknown';
      row.alert=this.alerts?.get(key)?.level;
      if(row.alert)li.dataset.alert=row.alert;else delete li.dataset.alert;
      const face=t.observedFace&&vehicleFaces[t.observedFace];
      if(face)li.dataset.vehicleFace=t.observedFace;else delete li.dataset.vehicleFace;
      if(t.building)li.dataset.building=t.building;else delete li.dataset.building;
      dot.dataset.kind=t.label===13?'air':vehicles.has(t.label)?'vehicle':'other';
      putText(kind,this.trackName(t)+' '+String(t.displayId??t.id).padStart(2,'0'));
      const body=Number.isFinite(t.bodyHeadingDeg)?
        (['rgb_road_motion','rgb_tentative'].includes(t.bodySource)?this.text('차체 추정 ','Body estimate '):this.text('차체 ','Body '))+
        fmtHeading(t.bodyHeadingDeg):null;
      const movement=Number.isFinite(t.courseDeg)?
        (t.travelDirection==='reverse'?this.text('후진 ','Reversing '):this.text('이동 ','Travel '))+fmtHeading(t.courseDeg):null;
      const lane=vehicles.has(t.label)&&t.motion==='stationary'?this.text('정지','Stationary'):
        t.laneIntent==='crossed'?this.text('중앙선 통과 추정','Centreline crossing'):
        t.laneIntent==='keeping'?this.text('차로 유지 추정','Holding lane'):
        t.laneIntent==='maneuver'?this.text('횡이동 관측','Lateral movement'):null;
      const axis=vehicles.has(t.label)&&!body&&(Number.isFinite(t.axisDeg)||Number.isFinite(t.bodyAxisYaw))?
        this.text('차체 축만 확인','Body axis only'):null;
      putText(detail,t.occludedByBuilding?this.text('건물 가림, 위치 예측 ','Behind building, predicted ')+t.age.toFixed(1)+' s':
        t.occludedByTraffic?this.text('교통 가림, 위치 예측 ','Occluded by traffic, predicted ')+t.age.toFixed(1)+' s':
        t.remembered?this.text('최근 관측 ','Last seen ')+t.age.toFixed(1)+' s':
        t.positionKind==='map_optical_landmark'?this.text('지도 위치, 영상 확인','Map position, visually confirmed'):
        t.coasting?this.text('마지막 관측 ','Last seen ')+t.age.toFixed(1)+this.text('초 전, 추정',' s ago, estimated'):
        t.positionKind==='canine_patch'?this.text('영상 무늬 추적','Image patch tracked'):t.label===5?this.text(t.building?'지도 건물과 일치':'관측 벽면',t.building?'Matched map building':'Observed wall'):
        [face&&this.text(...face),body||axis,movement,lane].filter(Boolean).join(', ')||
        (t.motion==='stationary'?this.text('정지','Stationary'):this.text('방향 미확인','Heading unresolved')));
      const ranged=t.positionKind==='perspective_foot'||t.positionKind==='perspective_wheels';
      const spread=ranged&&t.interval_m?(t.interval_m[1]-t.interval_m[0])/2:null;
      putText(measure,d.toFixed(1)+(spread>=1?' ± '+spread.toFixed(1):'')+' m');
      li.style.opacity=String(.32+.68*(t.displayAlpha??1));
      measure.title=t.coasting&&Number.isFinite(t.positionSigma)?
        this.text('예측 수평 위치 표준편차 약 ','Estimated horizontal position standard deviation about ')+t.positionSigma.toFixed(1)+' m':
        spread>=1?this.text('촬영 높이와 윤곽 오차를 반영한 추정 거리 폭','Estimated range spread from altitude and outline uncertainty'):'';
    }
    let index=0;
    // What is near or closing comes first, then by distance.
    const rank=row=>row.alert==='close'?-2:row.alert?-1:row.band;
    for(const row of [...this.rows.values()].sort((a,b)=>rank(a)-rank(b)||a.band-b.band)){
      const at=this.list.children[index++]??null;
      if(at!==row.li)this.list.insertBefore(row.li,at);
    }
  }
  trackName(t){return t.name??(t.label===5?this.text('건물면','Facade'):this.labels[t.label]);}
  placeLabels(list,bearing){
    this.landingOverlay?.project(this.scene);
    this.compass.style.transform='rotate('+bearing+'deg)';
    // The arrow points the way the wind blows: from its bearing, across the map as it is turned.
    if(this.windChip&&!this.windChip.hidden)this.windArrow.style.transform='rotate('+(bearing+this.windFrom+180)+'deg)';
    const present=new Set(),used=new Set(),candidates=[],boxes=[],w=this.layer.clientWidth,h=this.layer.clientHeight;
    const people=list.filter(p=>p.track?.label===1).length;
    this.compactPeople=people>=(this.compactPeople?4:6);
    const resized=w!==this.labelWidth||h!==this.labelHeight;this.labelWidth=w;this.labelHeight=h;
    const wasPlaced=key=>this.tags.get(key)?.placed?1:0;
    for(const {key,x,y,track,groundRange,alpha=1} of list.sort((a,b)=>a.priority-b.priority||wasPlaced(b.key)-wasPlaced(a.key))){
      // Names are a choice of the operator; a flier that is near is always named, with its distance.
      const alert=track?this.alerts?.get(key):null;
      if(track&&!this.showTrackLabels&&!alert)continue;
      if(x<5||x>w-5||y<8||y>h-5)continue;
      present.add(key);
      let tag=this.tags.get(key);
      if(!tag){tag=this.layer.ownerDocument.createElement('span');tag.className='street-tag';this.tags.set(key,tag);this.layer.append(tag);}
      const kind=!track?'ego':track.label===13?'air':vehicles.has(track.label)?'vehicle':'other';
      if(tag.dataset.kind!==kind)tag.dataset.kind=kind;
      tag.style.opacity=String(alpha);
      // The dock reports every missed exposure. Avoid flashing the label's
      // border for ordinary gaps between two photos of the same object.
      const detailRate=track?.label===5||track?.label===13||track?.positionKind==='map_optical_landmark';
      tag.classList.toggle('street-estimated',Boolean(track?.occludedByBuilding||(track?.coasting||track?.remembered)&&track.age>(detailRate?1.15:.4)));
      const compact=this.compactPeople&&track?.label===1,number=track?String(track.displayId??track.id).padStart(2,'0'):'';
      const title=track?(track.building?this.trackName(track):this.trackName(track)+' '+number):this.text('내 드론','My drone');
      const caption=alert?this.trackName(track)+' '+alert.range.toFixed(0)+' m':
        (compact?number:title)+(track?.occludedByBuilding?', '+this.text('예측','predicted'):groundRange>=25?', '+Math.round(groundRange)+' m':'');
      if(alert){if(tag.dataset.alert!==alert.level)tag.dataset.alert=alert.level;}else if(tag.dataset.alert)delete tag.dataset.alert;
      if(tag.textContent!==caption){tag.textContent=caption;tag.cachedWidth=0;}
      if(tag.title!==title)tag.title=title;
      tag.classList.toggle('street-person-id',compact);
      candidates.push({tag,key,x,y});
    }
    // Read all caption sizes together so a crowd does not force a layout for each individual label.
    for(const {tag,key,x,y} of candidates){
      if(resized||!tag.cachedWidth){tag.cachedWidth=tag.offsetWidth;tag.cachedHeight=tag.offsetHeight;}
      const tw=tag.cachedWidth,th=tag.cachedHeight;
      const left=Math.max(4,Math.min(w-tw-4,x-tw/2));
      const slots=tag.slot==null?[0,1,2,3]:[tag.slot,...[0,1,2,3].filter(i=>i!==tag.slot)];
      for(const slot of slots){
        const top=y-th-4-slot*(th+4);
        const pad=tag.placed&&slot===tag.slot?1:4;
        if(top<2||boxes.some(b=>left<b.x+b.w+pad&&left+tw+pad>b.x&&top<b.y+b.h+pad&&top+th+pad>b.y))continue;
        tag.slot=slot;boxes.push({x:left,y:top,w:tw,h:th,tag});used.add(key);break;
      }
    }
    for(const {x,y,tag} of boxes)tag.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px)';
    for(const [key,tag] of this.tags){
      if(!present.has(key)){tag.remove();this.tags.delete(key);}
      else {tag.placed=used.has(key);tag.style.visibility=tag.placed?'':'hidden';}
    }
  }
  reset(){
    this.landingOverlay?.clear();this.landingPresented=null;
    this.resetTerrain();
    this.opticalError=null;
    this.inspector.close();this.releasePictures();this.filter?.clear();
    this.pose=this.observedPose=null;this.autoCamera=null;this.last=[];this.compactPeople=false;this.registration?.reset();this.baseAnchor=null;
    this.lastHudExposure=this.inspectedExposure=null;this.lastHud=-Infinity;
    this.scene?.clear();this.setObjects([],null);this.ctx.clearRect(0,0,this.preview.width,this.preview.height);
    this.el('.street-locator').hidden=true;delete this.host.dataset.frame;
    if(this.paired){
      const cameraButton=this.el('[data-open-rig]');
      cameraButton.disabled=true;cameraButton.title=this.text('카메라 영상 대기','Waiting for camera images');
    }else{
      for(const id of ['height','heading','nav'])this.el('[data-'+id+']').textContent='—';
    }
    this.el('[data-coords]').textContent='';
    this.notice(this.text('기체 위치와 카메라 영상 대기','Waiting for aircraft position and cameras'));
  }
  close(){this.active=false;this.reset();}
  dispose(){
    this.dead=true;this.active=false;this.themeObserver?.disconnect();this.resetTerrain();
    this.photoreal?.dispose();this.photoreal=null;
    this.landingOverlay?.dispose();
    this.releasePictures();this.controller?.abort();this.scene?.dispose();
  }
}
