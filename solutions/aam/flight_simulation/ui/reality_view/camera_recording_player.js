import {readInertialWindow} from '/communication/drone_inertial_frame.js';
import {CameraNavigation} from '/visualization/drone_inertial_navigation.js';
import {readCameraFrame} from '/communication/drone_camera_stream.js';
import {stereoBaseline} from '/visualization/camera_facade_stereo.js';
import {CameraIntraDecoder} from './camera_intra.js';

const endpoint = '/api/v1/drone/camera-recordings';
const element = id => document.getElementById(id);

async function read(url, signal) {
  const response = await fetch(url, {signal, cache:'no-store'});
  if (!response.ok) throw Error('HTTP ' + response.status);
  return response;
}

function nearestExposure(frames, time) {
  const target=Number(time);
  if (!frames.length || !Number.isFinite(target)) return 0;
  let left=0, right=frames.length-1;
  while (left < right) {
    const mid=Math.floor((left+right)/2);
    if (frames[mid][1] < target) left=mid+1;
    else right=mid;
  }
  if (left > 0 && target-frames[left-1][1] < frames[left][1]-target) return left-1;
  return left;
}

export class CameraRecordingPlayer {
  constructor(text, reset, decode, viewName=()=>'raw', lookAngles=()=>null, trafficFocused=()=>false) {
    this.text = text;
    this.reset = reset;
    this.decode = decode;
    this.referencePictures = new CameraIntraDecoder();
    this.viewName = viewName;
    this.lookAngles = lookAngles;
    this.trafficFocused = trafficFocused;
    this.select = element('recording-choice');
    this.slider = element('replay-time');
    this.play = element('replay-play');
    this.previous = element('replay-previous');
    this.next = element('replay-next');
    this.output = element('replay-readout');
    this.permalink = element('replay-link');
    this.select.onchange = () => this.open(this.select.value);
    this.slider.onchange = () => this.seek(Number(this.slider.value));
    this.play.onclick = () => this.playing ? this.pause() : this.resume();
    this.previous.onclick = () => this.seek(this.index-1);
    this.next.onclick = () => this.seek(this.index+1);
    element('camera-playback').hidden = false;
  }

  async list(requested, time) {
    try {
      const records = (await (await read(endpoint)).json()).filter(r => r.count > 0);
      if (requested && !records.some(r => r.run_id === requested))
        records.unshift(await (await read(endpoint + '/' + encodeURIComponent(requested))).json());
      this.select.replaceChildren(...records.map(record => {
        const date = new Date(record.started_at).toLocaleString(document.documentElement.lang);
        return new Option(date + ', ' + record.count + this.text('프레임', ' frames'), record.run_id);
      }));
      // With nothing recorded the page is one short line: no player, tabs or empty camera tiles.
      document.body.toggleAttribute('data-no-recordings', !records.length);
      const empty = element('recording-empty');
      if (empty) {
        empty.hidden = Boolean(records.length);
        empty.querySelector('.adt-empty').title = this.text('비행 창의 원본 기록을 켜고 날린 비행', 'Flights flown with Record originals on in the flight window');
        // Inside the reality view's frame the next flight can be made a recording in one press (studio.js).
        const next = element('record-next-flight'), frame = window.frameElement;
        next.hidden = !frame;
        next.title = this.text('비행 창의 원본 기록을 켜고 비행 보기로', 'Ticks Record originals in the flight window and opens the flight view');
        next.onclick = () => frame?.dispatchEvent(new CustomEvent('reality-view:record-flight'));
      }
      if (records.length) await this.open(requested || records[0].run_id, time);
    } catch (error) { this.fail(error); }
  }

  pause() {
    this.playing = false;
    clearTimeout(this.timer);
    this.autoRequest?.abort();
    this.autoRequest = null;
    this.play.textContent = this.text('재생', 'Play');
  }

  async open(id, time) {
    this.pause();
    this.request?.abort();
    const request = this.request = new AbortController();
    this.run = null;
    this.index = -1;
    this.permalink.hidden = true;
    this.previous.disabled = this.next.disabled = this.slider.disabled = this.play.disabled = true;
    this.reset();
    try {
      const index = await (await read(endpoint + '/' + id, request.signal)).json();
      if (request.signal.aborted) return;
      this.run = {id, frames:index.frames, nav:new CameraNavigation(), poses:[]};
      this.select.value = id;
      const url = new URL(location.href); url.searchParams.set('replay', id);
      if(time==null)url.searchParams.delete('t');
      history.replaceState(null, '', url);
      this.slider.max = Math.max(0, index.count-1);
      // With no moment asked for, a recording opens at its first exposure with a pose: before the inertial
      // navigation has settled (on the ground, before the takeoff) the map and the surround have nothing to show.
      if (index.count) await this.seek(time==null?await this.firstPosed(this.run,request.signal):nearestExposure(index.frames,time));
      else this.output.textContent = this.text('저장된 노출이 없습니다.', 'No exposures recorded.');
    } catch (error) { if (!request.signal.aborted) this.fail(error); }
  }

  async firstPosed(run, signal) {
    for (let i=0; i<Math.min(run.frames.length,128); i++) if (await this.poseAt(run,i,signal)) return i;
    return 0;
  }

  async poseAt(run, number, signal) {
    // Reintegrate only the original sensor headers, in capture order, even on a direct seek near landing.
    while (run.poses.length <= number) {
      const start = run.poses.length, count = Math.min(128,run.frames.length-start);
      const rows = await (await read(endpoint+'/'+run.id+'/navigation?start='+start+'&count='+count, signal)).json();
      signal.throwIfAborted();
      if (rows.length !== count) throw Error('Incomplete camera observation index');
      for (const [time, sensors] of rows) {
        const pose=sensors&&run.nav.estimate(sensors,readInertialWindow(sensors,time),time);
        run.poses.push(pose?{...pose,time_s:time}:null);
      }
    }
    return run.poses[number];
  }

  async stereoReference(pose,size,signal,reader){
    const run=this.run;
    if(!run||!Number.isFinite(pose.time_s))return null;
    let best=-1,score=Infinity;
    for(let i=nearestExposure(run.frames,pose.time_s)-1;i>=0&&pose.time_s-run.frames[i][1]<=4;i--){
      const distance=stereoBaseline(run.poses[i],pose);
      if(distance&&Math.abs(distance-2.8)<score){score=Math.abs(distance-2.8);best=i;}
    }
    if(best<0)return null;
    const frameUrl=endpoint+'/'+run.id+'/frames/'+best;
    const packet=readCameraFrame(await (await read(frameUrl,signal)).arrayBuffer());
    const image=await this.referencePictures.bitmap(packet,()=>read(frameUrl+'/image',signal).then(r=>r.blob()));
    try{
      signal.throwIfAborted();
      if(run!==this.run||packet.time!==run.frames[best][1])return null;
      if(image.height===1.5*image.width&&packet.observation?.rig?.lateral_mounts?.length===2){
        const {metricAndPhysicalCameras}=await import('./lateral_camera_projection.js');
        const mapped=await metricAndPhysicalCameras(image,packet.observation.rig);
        try{return reader.read(mapped,run.poses[best],size);}finally{mapped.close();}
      }
      return reader.read(image,run.poses[best],size);
    }finally{image.close();}
  }

  async seek(number, automatic=false) {
    if (!automatic) this.pause();
    const run = this.run;
    if (!run?.frames.length) return;
    number = Math.min(Math.max(0, number), run.frames.length-1);
    this.request?.abort();
    const request = this.request = new AbortController();
    this.autoRequest = automatic ? request : null;
    if (number !== this.index+1) this.reset();
    const frameUrl=endpoint+'/'+run.id+'/frames/'+number;
    try {
      const [packet,pose] = await Promise.all([
        read(frameUrl, request.signal).then(r=>r.arrayBuffer()),
        this.poseAt(run, number, request.signal),
      ]);
      request.signal.throwIfAborted();
      const decoded = await this.decode(packet, pose, request.signal, ()=>read(frameUrl+'/image',request.signal).then(r=>r.blob()));
      if (request.signal.aborted) return;
      if (!decoded) throw Error(this.text('카메라 프레임을 복호화할 수 없습니다.', 'Camera frame could not be decoded.'));
      this.index = number;
      this.slider.value = number;
      this.slider.disabled = this.play.disabled = false;
      this.previous.disabled = number === 0;
      this.next.disabled = number === run.frames.length-1;
      const [sequence,time] = run.frames[number];
      this.output.textContent = time.toFixed(2)+' / '+run.frames.at(-1)[1].toFixed(2)+' s, '+
        this.text('원본 프레임 ', 'Recorded frame ')+sequence;
      this.updateLink();
      if (this.playing) this.queue();
    } catch (error) { if (!request.signal.aborted) this.fail(error); }
  }

  updateLink() {
    if (!this.run || this.index < 0) return;
    const url=new URL(location.href);
    url.hash='';
    url.searchParams.set('replay',this.run.id);
    url.searchParams.set('t',this.run.frames[this.index][1]);
    const view = this.viewName();
    url.searchParams.set('view',view);
    const look = ['panorama','spatial_material'].includes(view) && this.lookAngles();
    if (look) url.searchParams.set('look',look.join(','));
    else url.searchParams.delete('look');
    const focus=this.trafficFocused();
    if (view==='panorama' && ['monument','arts','entrance'].includes(focus))url.searchParams.set('focus',focus);
    else if (['spatial_photo','spatial_material'].includes(view)&&focus) url.searchParams.set('focus',typeof focus==='string'?focus:'traffic');
    else url.searchParams.delete('focus');
    this.permalink.href=url.href;
    this.permalink.hidden=false;
  }

  async resume() {
    const run = this.run;
    if (!run?.frames.length || this.index < 0) return;
    if (this.index >= run.frames.length-1) {
      await this.seek(0);
      if (this.run !== run || this.index !== 0) return;
    }
    this.playing = true;
    this.play.textContent = this.text('일시정지', 'Pause');
    this.startWall = performance.now();
    this.startSim = this.run.frames[this.index][1];
    this.queue();
  }

  queue() {
    clearTimeout(this.timer);
    const next = this.index+1;
    if (next >= this.run.frames.length) { this.pause(); return; }
    const due = this.startWall + (this.run.frames[next][1]-this.startSim)*1000;
    this.timer = setTimeout(() => this.seek(next,true), Math.max(0,due-performance.now()));
  }

  fail(error) {
    this.pause();
    this.output.textContent = this.text('기록을 읽지 못했습니다. ', 'Could not read the recording. ')+error.message;
  }

  dispose() { this.pause(); this.request?.abort(); this.referencePictures.dispose(); }
}
