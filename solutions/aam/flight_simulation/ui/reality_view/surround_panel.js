import {CAMERA_ORDER} from '/visualization/drone_camera_rig.js';
import {libraryPanoramaLook} from '/visualization/sanghuh_envelope.js';
import {artsPanoramaLook} from '/visualization/konkuk_arts.js';

export function recordedLook(query){
  const fields=query?.split(',');
  if(fields?.length!==3||fields.some(v=>!v.trim()))return null;
  const angles=fields.map(Number);
  return angles.every(Number.isFinite)?angles:null;
}

function supportsFrame({observation, width, height}) {
  const rig = observation?.rig;
  const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (![1,2].includes(observation?.version) || observation.model_id !== 'camera' || rig?.projection !== 'equidistant' ||
      ![observation.height_m, observation.pitch_deg, observation.roll_deg, rig.hfov_deg].every(Number.isFinite) ||
      observation.height_m < 0 || rig.hfov_deg <= 0 || rig.hfov_deg >= 360 ||
      rig.width_px !== width || rig.height_px !== height || width !== height ||
      !Array.isArray(rig.mounts) || rig.mounts.length !== 4) return false;
  return CAMERA_ORDER.every(id => {
    const mount = rig.mounts.find(m => m?.id === id);
    if (!mount || ![mount.offset_frd_m, mount.direction_frd, mount.image_up_frd].every(vector)) return false;
    const {direction_frd: d, image_up_frd: u} = mount;
    return Math.abs(Math.hypot(...d) - 1) < .001 && Math.abs(Math.hypot(...u) - 1) < .001 &&
      Math.abs(d.reduce((sum, v, i) => sum + v * u[i], 0)) < .001;
  });
}

export class SurroundPanel {
  constructor(text) {
    this.text = text;
    const get = id => document.getElementById(id);
    this.stage = get('surround-stage');
    this.canvas = get('surround-canvas');
    this.message = get('surround-message');
    this.status = get('surround-status');
    this.scale = get('scale');
    this.nose = get('nose');
    this.hint = get('view-hint');
    this.followButton = get('follow-library');
    this.monumentButton = get('follow-monument');
    this.entranceButton = get('follow-entrance');
    this.fieldLink = get('open-field-photos');
    this.landmark = 'library';
    this.follow = true;
    for(const [name,button] of [['library',this.followButton],['monument',this.monumentButton],['entrance',this.entranceButton]]){
      button.onclick=()=>{this.setFollow(this.landmark!==name||!this.follow,name);this.present();};
    }
    this.retry = get('surround-retry');
    this.modes = {top: get('mode-top'), orbit: get('mode-orbit'), panorama: get('mode-panorama')};
    for (const [mode, button] of Object.entries(this.modes)) button.onclick = () => this.setMode(mode);
    for (const [action, label] of [['in', text('확대', 'Zoom in')], ['out', text('축소', 'Zoom out')]]) {
      const button = get('zoom-' + action);
      button.setAttribute('aria-label', label);
      button.title = label;
      button.onclick = () => this.navigate(action);
    }
    get('reset-view').onclick = () => { this.view?.reset(); if(!this.followButton.hidden){this.setFollow(true,'library');this.present();} };
    this.retry.onclick = () => {this.failed = false; this.present();};
    this.canvas.onkeydown = event => {
      const action = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', '+': 'in', '=': 'in', '-': 'out'}[event.key];
      if (!action) return;
      event.preventDefault();
      this.navigate(action);
    };
    this.setMode('top');
  }

  setMode(mode) {
    this.mode = mode;
    this.stage.dataset.mode = mode;
    for (const [name, button] of Object.entries(this.modes)) button.setAttribute('aria-pressed', String(name === mode));
    this.hint.textContent = mode === 'top' ? this.text('기수 방향을 위로 맞춘 지면 투영', 'Ground projection, nose up') :
      this.text('드래그 또는 방향키로 회전, 휠이나 두 손가락으로 확대', 'Drag or use arrow keys to orbit, scroll or pinch to zoom');
    this.view?.setMode(mode);
    if (mode === 'panorama') this.showLook(this.view?.lookAngles() ?? this.initialLook ?? [0,0,66]);
    this.showTour(mode==='panorama'?this.tour():null);
    if(this.active && this.loaded) this.present();
    this.overlays();
  }

  navigate(action) {
    if (this.mode==='panorama') this.setFollow(false);
    this.view?.navigate(action);
  }

  setFollow(active,landmark=this.landmark) {
    this.follow = active;
    this.landmark = landmark;
    this.followButton.setAttribute('aria-pressed',String(active && landmark==='library' && !this.followButton.hidden));
    this.monumentButton.setAttribute('aria-pressed',String(active && landmark==='monument' && !this.monumentButton.hidden));
    this.entranceButton.setAttribute('aria-pressed',String(active && landmark==='entrance' && !this.entranceButton.hidden));
  }

  tour() {
    const ref=this.sample?.observation?.reference;
    if(!Array.isArray(ref))return null;
    // Archived recordings identify the surveyed course by their own GNSS reference.
    return this.tours?.find(tour=>Math.abs(ref[0]-tour.origin.latitude)<1e-6 &&
      Math.abs(ref[1]-tour.origin.longitude)<1e-6)??null;
  }

  showTour(tour) {
    const arts=tour?.id==='campus_arts';
    this.followButton.hidden=!tour;
    this.monumentButton.hidden=!tour||arts;
    this.entranceButton.hidden=!arts;
    const label=arts?this.text('예술문화관 따라보기','Follow art school'):this.text('도서관 따라보기','Follow library');
    if(this.followButton.textContent!==label)this.followButton.textContent=label;
    if(tour&&(arts&&this.landmark==='monument'||!arts&&this.landmark==='entrance'))this.setFollow(this.follow,'library');
    const fieldSite=this.tour()?.id==='campus_arts'?'arts':'library';
    if(this.fieldLink&&this.fieldLink.dataset.site!==fieldSite){
      this.fieldLink.dataset.site=fieldSite;
      const url=new URL(this.fieldLink.href);url.searchParams.set('site',fieldSite);this.fieldLink.href=url.href;
    }
  }

  followedSite() {
    if(!this.follow)return null;
    return this.tour()?.id==='campus_arts'&&this.landmark==='library'?'arts':this.landmark;
  }

  async loadTour() {
    try {
      const r=await fetch('/api/v1/drone/urban/campus',{signal:AbortSignal.timeout(10000)});
      if(r.ok)this.tours=(await r.json()).courses.filter(c=>['campus_library','campus_library_corner','campus_arts'].includes(c.id));
    } catch { /* Free panorama remains available if the course catalogue is offline. */ }
    if(!this.disposed&&this.active&&this.loaded) this.present();
  }

  restoreLook(query) {
    const angles=recordedLook(query);
    if(!angles)return;
    this.setFollow(false);
    this.initialLook = angles;
    this.view?.setLook(...angles);
  }

  showLook(angles) {
    const [azimuth, elevation, fov] = angles.map(Math.round);
    this.hint.textContent = this.text('기수 기준 ', 'Relative bearing ') + azimuth + '°, ' +
      this.text('고각 ', 'Elevation ') + elevation + '°, ' + this.text('세로 화각 ', 'Vertical FOV ') + fov +
      this.text('°, 드래그로 둘러보기', '°, drag to look around');
    this.onLookChange?.();
  }

  overlays() {
    this.scale.hidden = this.nose.hidden = this.mode !== 'top' || this.stage.dataset.state !== 'live';
  }

  setStatus(state, message = '') {
    if (this.stage.dataset.state !== state) this.stage.dataset.state = state;
    if (this.status.textContent !== message) this.status.textContent = message;
    this.message.hidden = state === 'live';
    this.retry.hidden = state !== 'error';
    this.overlays();
  }

  setActive(active) {
    this.active = active;
    if (!active) this.view?.setActive(false);
    else this.present();
  }

  frame(sample) {
    this.sample = sample;
    if (this.active) this.present();
  }

  present() {
    const sample = this.sample;
    if(sample?.observation?.reference && !this.tourRequest)this.tourRequest=this.loadTour();
    const tour=this.mode==='panorama'&&this.tour();
    this.showTour(tour&&supportsFrame(sample)?tour:null);
    this.setFollow(this.follow);
    if (!sample || !supportsFrame(sample)) {
      this.view?.setActive(false);
      delete this.stage.dataset.frame;
      if (!sample) this.setStatus('waiting', this.text('카메라 영상 대기 중', 'Waiting for camera frames'));
      else this.setStatus('uncalibrated', this.text('이 영상에 카메라 보정값과 촬영 자세가 없습니다. 새 시험 비행을 시작하세요.',
        'This stream lacks supported calibration and pose. Start a new test flight.'));
      return;
    }
    if (!this.loaded) {
      if (!this.failed) {
        this.setStatus('loading', this.text('기체 모델과 합성 화면을 여는 중', 'Loading aircraft and surround view'));
        if (!this.loading) void this.load();
      } else this.setStatus('error', this.text('합성 화면 또는 기체 모델을 열 수 없습니다.', 'Could not load surround view or aircraft.'));
      return;
    }
    const look=tour&&this.follow?(tour.id==='campus_arts'?artsPanoramaLook:libraryPanoramaLook)(
      sample.observation,tour.launch_ne_m,this.landmark):null;
    this.view.update(sample.observation,sample.bitmap,look);
    if (!this.view.active) this.view.setActive(true);
    this.setStatus('live');
    this.stage.dataset.frame = String(sample.sequence);
  }

  async load() {
    this.loading = true;
    try {
      const [module, response] = await Promise.all([import('/visualization/drone_surround_view.js'),
        fetch('/api/v1/drone/config', {signal: AbortSignal.timeout(12000)})]);
      if (!response.ok) throw new Error('Aircraft catalog unavailable');
      const config = await response.json();
      const model = config.models.find(m => m.id === 'camera');
      if (this.disposed) return;
      const view = this.view = new module.DroneSurroundView(this.canvas, px => {
        const metres = px > 150 ? .25 : px > 75 ? .5 : px > 20 ? 1 : 2;
        this.scale.style.width = (metres * px) + 'px';
        this.scale.textContent = metres + ' m';
      });
      view.onLookChange = angles => this.showLook(angles);
      view.onManualLook = () => this.setFollow(false);
      if (this.initialLook) view.setLook(...this.initialLook);
      await view.loadModel(model.model_url);
      if (this.disposed) return;
      this.loaded = true;
      view.setMode(this.mode);
    } catch (error) {
      if (this.disposed) return;
      console.error('Surround view:', error);
      this.view?.dispose();
      this.view = null;
      this.failed = true;
    } finally {
      this.loading = false;
      if (!this.disposed && this.active) this.present();
    }
  }

  dispose() { this.disposed = true; this.view?.dispose(); }
}
