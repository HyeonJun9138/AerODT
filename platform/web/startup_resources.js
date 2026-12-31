// What the browser says of a request that got no answer is English and technical: this is what a person reads instead.
const noAnswer=()=>Object.assign(new Error('응답 지연, 다시 시도 필요'),{name:'TimeoutError'});
export const unanswered=error=>error?.name==='TimeoutError'?noAnswer():error instanceof TypeError?Object.assign(new Error('서버 연결 끊김, 다시 시도 필요'),{cause:error}):error;
export async function getJSON(url,{signal,method='GET',headers,body,timeoutMs=12000}={}) {
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);
  const timer=setTimeout(()=>controller.abort(noAnswer()),timeoutMs);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try {
    const response=await fetch(url,{signal:controller.signal,cache:'no-store',method,headers,body}).catch(error=>{throw unanswered(error);});
    if(!response.ok)throw Object.assign(new Error(`HTTP ${response.status}`),{status:response.status});
    return await response.json();
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

export async function sendJSON(method,url,body,headers={},timeoutMs=12000) {
  const response=await fetch(url,{method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)}).catch(error=>{throw unanswered(error);});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(data?.message || `HTTP ${response.status}`),{data,status:response.status});
  return data;
}

// Start independent network work together. Each optional response settles on
// its own; a missing catalogue must not discard a valid live snapshot.
export function startStartupResources({loadEngine,loadJSON,signal}) {
  const engine=Promise.resolve().then(()=>loadEngine({signal}));
  // The shell is still being assembled when the network may fail. Keep the
  // rejection observed now and let the boot await report the original error.
  engine.catch(()=>{});
  const data=Promise.allSettled([
    Promise.resolve().then(()=>loadJSON('/api/visual-assets',{signal})),
    // No domain is chosen yet, so only the clock and the sources: the whole sky
    // here was eighteen megabytes parsed on the main thread before the first frame.
    Promise.resolve().then(()=>loadJSON('/api/live/snapshot?scope=none',{signal})),
  ]);
  return {engine,data};
}

// Cesium 1.143.0 tests material uniforms with `instanceof OffscreenCanvas`
// even when a WebGL2 browser lacks that global. Only supply the type test.
// A non-callable value leaves our worker paths on the HTML canvas fallback.
function prepareCanvasCheck(scope) {
  if(scope.Cesium?.VERSION!=='1.143.0'||scope.OffscreenCanvas!==undefined)return;
  Reflect.defineProperty(scope,'OffscreenCanvas',{
    value:Object.freeze({[Symbol.hasInstance](){return false;}}),
    configurable:true,writable:true,
  });
}

// One owner for script callbacks, timeout and abort. Late load/error callbacks
// from an abandoned navigation cannot restart an already failed boot.
export const CESIUM_ASSETS='https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/';
function engineRoot(document){
  const local=document.documentElement?.dataset?.cesiumRoot;
  return local==='/static/browser/cesium-1.143.0/'?local:CESIUM_ASSETS;
}
export function loadStartupEngine({document,scope=globalThis,signal,
  baseUrl=engineRoot(document),
  timeoutMs=30000,setTimer=setTimeout,clearTimer=clearTimeout}={}) {
  if(signal?.aborted)return Promise.reject(new Error('화면 준비 취소'));
  scope.CESIUM_BASE_URL=baseUrl;
  if(scope.Cesium){prepareCanvasCheck(scope);return Promise.resolve();}
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    let settled=false,timer=null;
    const finish=error=>{
      if(settled)return;
      settled=true;clearTimer(timer);signal?.removeEventListener('abort',abort);
      script.onload=null;script.onerror=null;
      if(error){script.remove();reject(error);}else{prepareCanvasCheck(scope);resolve();}
    };
    const abort=()=>finish(new Error('화면 준비 취소'));
    script.src=baseUrl+'Cesium.js';script.async=true;
    script.onload=()=>finish(scope.Cesium?null:new Error('Cesium 초기화 실패'));
    script.onerror=()=>finish(new Error('시각화 엔진 수신 실패, 네트워크 확인 필요'));
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimer(()=>finish(new Error('시각화 엔진 연결 시간 초과, 네트워크 확인 필요')),timeoutMs);
    try{document.head.append(script);}catch(error){finish(error);}
  });
}

// The HTML can preload these bytes without blocking the loading surface's
// first paint. The boot still waits for the stylesheet before creating Cesium,
// so its canvas is never sized against an unstyled viewer container.
export function loadStartupStylesheet({document,signal,
  url=engineRoot(document)+'Widgets/widgets.css',
  timeoutMs=30000,setTimer=setTimeout,clearTimer=clearTimeout}={}) {
  if(signal?.aborted)return Promise.reject(new Error('화면 준비 취소'));
  // An independent 3D studio may already have applied these widgets.
  const absolute=url.startsWith('/')&&document.baseURI?new URL(url,document.baseURI).href:url;
  if(Array.from(document.styleSheets??[]).some(sheet=>(sheet.href===url||sheet.href===absolute)&&!sheet.disabled))return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const link=document.createElement('link');
    let settled=false,timer=null;
    const finish=error=>{
      if(settled)return;
      settled=true;clearTimer(timer);signal?.removeEventListener('abort',abort);
      link.onload=null;link.onerror=null;
      if(error){link.remove();reject(error);}else resolve();
    };
    const abort=()=>finish(new Error('화면 준비 취소'));
    link.rel='stylesheet';link.href=url;
    link.onload=()=>finish();
    link.onerror=()=>finish(new Error('지도 화면 스타일 수신 실패, 네트워크 확인 필요'));
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimer(()=>finish(new Error('지도 화면 스타일 연결 시간 초과, 네트워크 확인 필요')),timeoutMs);
    try{document.head.append(link);}catch(error){finish(error);}
  });
}
