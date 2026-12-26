import {StreetPanel} from './street_panel.js';
import {readStoredTheme,resolveTheme} from '../../../../../platform/web/design_system/theme.js';
import {MAP_CREDITS,creditInFrame} from './companion_credits.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
joinWorkspace();

const params=new URLSearchParams(location.search),english=params.get('lang')==='en';
const text=(ko,en)=>english?en:ko;
document.documentElement.lang=english?'en':'ko';
document.documentElement.dataset.theme=resolveTheme({stored:readStoredTheme(),prefersLight:matchMedia('(prefers-color-scheme: light)').matches});
const panel=new StreetPanel(document.querySelector('main'),text,{sample:true});
creditInFrame('reality-view-sample',MAP_CREDITS);
const live=document.createElement('a');live.className='street-live-link';
live.href='/?course=campus_lakeside&layout=service#/drone/ai_labs/reality_view';
live.textContent=text('실시간 비행','Live flight');
panel.el('.street-instruments').append(live);
const video=document.createElement('video');video.muted=true;video.playsInline=true;video.loop=true;video.preload='auto';
const play=panel.el('[data-play]'),seek=panel.el('[data-time]'),timer=panel.el('[data-timecode]');
let raf=0,videoCallback=0,last=-1,dead=false,duration=0;
const updateButton=()=>{play.textContent=video.paused?text('재생','Play'):text('일시정지','Pause');};
try {
  const [sample]=await Promise.all([fetch('./street_sample.json').then(r=>{if(!r.ok)throw Error('Sample '+r.status);return r.json();}),panel.open()]);
  if(!panel.scene)throw Error(text('지도를 읽을 수 없습니다','Map unavailable'));
  const frames=sample.frames,start=frames[0].pose.time_s;
  duration=frames.at(-1).pose.time_s-start;seek.max=String(duration);
  function render(mediaTime=video.currentTime){
    if(video.readyState<2||video.seeking)return;
    const t=Math.min(duration,mediaTime);
    // The video is encoded at the capture cadence. Select only the optical observations from this exposure.
    const idx=Math.min(frames.length-1,Math.floor(t*(frames.length-1)/duration+1e-5));
    if(idx!==last){
      const {pose,tracks}=frames[idx];panel.position(pose,sample.course);panel.setObjects(tracks,pose);
      panel.picture(video);last=idx;panel.host.dataset.frame=String(idx);
    }
    seek.value=String(t);timer.textContent=t.toFixed(1)+' / '+duration.toFixed(0)+' s';
  }
  function tick(){render();if(!dead&&!video.paused)raf=requestAnimationFrame(tick);}
  function presented(now,metadata){
    if(dead)return;
    render(metadata.mediaTime);videoCallback=video.requestVideoFrameCallback(presented);
  }
  if(video.requestVideoFrameCallback)videoCallback=video.requestVideoFrameCallback(presented);
  video.addEventListener('play',()=>{updateButton();if(!video.requestVideoFrameCallback){cancelAnimationFrame(raf);tick();}});
  video.addEventListener('pause',()=>{updateButton();cancelAnimationFrame(raf);render();});
  video.addEventListener('seeked',()=>render());
  video.addEventListener('loadeddata',()=>{
    // The panel reads a picture's size from width and height, which a video element outside the page leaves at 0:
    // the sample's four-lens atlas was taken for six lenses of no size and the camera tiles stayed dark.
    video.width=video.videoWidth;video.height=video.videoHeight;
    const v=Number(params.get('t')??6);video.currentTime=Number.isFinite(v)?Math.max(0,Math.min(duration,v)):0;
    render();
    if(!params.has('t'))void video.play().catch(updateButton);
  },{once:true});
  video.addEventListener('error',()=>panel.notice(text('카메라 기록을 재생할 수 없습니다','Camera recording unavailable')));
  play.onclick=()=>video.paused?void video.play().catch(updateButton):video.pause();
  seek.oninput=()=>{video.pause();video.currentTime=Number(seek.value);};
  panel.el('.street-playback').hidden=false;video.src='./street_cameras.mp4';video.load();
  if(params.get('view')==='top')panel.el('[data-mode=top]').click();
} catch(e){panel.notice(text('관측 기록 열기 실패, ','Recording unavailable, ')+e.message);}
window.addEventListener('pagehide',()=>{dead=true;cancelAnimationFrame(raf);if(videoCallback)video.cancelVideoFrameCallback(videoCallback);
  video.pause();video.removeAttribute('src');video.load();panel.dispose();},{once:true});
