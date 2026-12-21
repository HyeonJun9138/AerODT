// One temporary scene per requested report. The operational viewer is never reused.
import {VertiportLayer} from './vertiport_layer.js';

export function modelReadiness(layer) {
  const records = [...(layer.facilityDetail?.records.values() ?? [])];
  return {total: records.length, ready: records.filter(r => r.readySeen && r.textureReady).length,
    failed: records.filter(r => r.failures >= 3).length};
}

const aborted = () => new DOMException('보고서 생성을 취소했습니다.', 'AbortError');
function pause(signal, milliseconds = 50) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {reject(aborted());return;}
    const stop = () => {clearTimeout(timer);signal?.removeEventListener('abort',stop);reject(aborted());};
    const timer = setTimeout(() => {signal?.removeEventListener('abort',stop);resolve();}, milliseconds);
    signal?.addEventListener('abort',stop,{once:true});
  });
}

export class DesignReportRenderer {
  constructor({C=globalThis.Cesium,document=globalThis.document}={}) {
    if (!C?.Viewer) throw new Error('3D 지도가 준비된 뒤 다시 생성해 주세요.');
    this.C=C;this.host=document.createElement('div');
    this.host.setAttribute('aria-hidden','true');
    Object.assign(this.host.style,{position:'fixed',left:'-4000px',top:'0',width:'1400px',height:'1000px',pointerEvents:'none'});
    document.body.append(this.host);
    try {
      this.viewer=new C.Viewer(this.host,{baseLayer:false,globe:false,skyBox:false,skyAtmosphere:false,
        animation:false,timeline:false,geocoder:false,homeButton:false,sceneModePicker:false,baseLayerPicker:false,
        navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,useDefaultRenderLoop:false,
        contextOptions:{webgl:{alpha:false,antialias:true,preserveDrawingBuffer:true}}});
      const viewer=this.viewer,scene=viewer.scene;
      scene.backgroundColor=C.Color.WHITE;
      if(scene.sun)scene.sun.show=false;if(scene.moon)scene.moon.show=false;scene.fog.enabled=false;
      scene.postProcessStages.fxaa.enabled=true;viewer.resolutionScale=1;viewer.useBrowserRecommendedResolution=true;
      scene.light=new C.DirectionalLight({direction:new C.Cartesian3(-.5,-.2,-1),intensity:2});
      viewer.clock.currentTime=C.JulianDate.fromIso8601('2026-01-01T03:00:00Z');viewer.clock.shouldAnimate=false;
      this.layer=new VertiportLayer(C,viewer,{groundHeights:async points=>points.map(()=>0),heightAt:()=>0});
      this.layer.setLightsEnabled(false);
      this.frame=0;
      this.removeFrame=scene.preRender.addEventListener(()=>{
        this.layer.tickLights(0);this.layer.tickFacilityDetail(performance.now(),++this.frame);
      });
      this.removeError=scene.renderError.addEventListener((_scene,error)=>{this.error=error;});
      viewer.resize();
    } catch(error) {this.destroy();throw error;}
  }
  async render(record,signal) {
    if(signal?.aborted||this.destroyed)throw aborted();
    const C=this.C,viewer=this.viewer,layer=this.layer;
    layer.clear();await layer.place(record.id,record);
    if(signal?.aborted||this.destroyed)throw aborted();
    const radius=Math.max(...record.layout.platform.corners_m.map(p=>Math.hypot(p[0],p[1])));
    const target=C.Cartesian3.fromDegrees(record.longitude,record.latitude,record.platform_height_m*.65);
    viewer.camera.lookAt(target,new C.HeadingPitchRange(C.Math.toRadians(record.heading_deg+20),C.Math.toRadians(-37),radius*3.15+record.platform_height_m));
    const transform=C.Transforms.eastNorthUpToFixedFrame(target);
    viewer.scene.light.direction=C.Matrix4.multiplyByPointAsVector(transform,new C.Cartesian3(.35,.5,-1),new C.Cartesian3());
    C.Cartesian3.normalize(viewer.scene.light.direction,viewer.scene.light.direction);
    const deadline=performance.now()+60000;
    let stable=0;
    while(performance.now()<deadline) {
      if(signal?.aborted||this.destroyed)throw aborted();
      viewer.render();
      if(this.error)throw new Error('3D 그림 렌더링에 실패했습니다. 다시 시도해 주세요.');
      const status=modelReadiness(layer);
      if(status.failed)throw new Error(`${record.name}: 시설 모델을 불러오지 못했습니다. 다시 시도해 주세요.`);
      if(status.total>0&&status.total===status.ready)stable++;else stable=0;
      if(stable>=8) {
        this.lastEvidence={id:record.id,...status,width:viewer.canvas.width,height:viewer.canvas.height};
        return viewer.canvas.toDataURL('image/png').split(',')[1];
      }
      await pause(signal);
    }
    throw new Error(`${record.name}: 3D 모델 준비 시간이 초과되었습니다. 다시 시도해 주세요.`);
  }
  destroy() {
    if(this.destroyed)return;this.destroyed=true;
    this.removeFrame?.();this.removeError?.();
    try {this.layer?.destroy();} finally {
      if(this.viewer&&!this.viewer.isDestroyed())this.viewer.destroy();
      this.host?.remove();
    }
  }
}
