import {loadStartupEngine,loadStartupStylesheet} from '../../../../../platform/web/startup_resources.js';
import {releaseWidgetContext} from '/visualization/webgl_release.js';
import {paceWidget} from '/visualization/frame_pace.js';
import {loadVWorldBuildings} from '/visualization/building_streaming.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {elevation,propagationFrame,replayPaths,startReplay} from './link_replay.js';

// CommSim's 3D of the analysed area: the ground and the buildings the analysis used, the stations, the corridor, the
// receiving point and the chosen link's paths. It is one of CommSim's views (DESIGN.md "바깥과 안"), chosen in the bar:
// it fills the scene in the map's place, its tools stand at the scene's top left and its key at the bottom left as the
// map's do, the panels float over it as over the map, and what it credits is listed by the frame's 출처
// (shell/scene_credits.js). The sky behind the area follows the theme, as the map under it does (comm_globe.css).

// The scene's colours: one list for the drawing and its key, so the two cannot part. `sky` is the dark theme's backdrop,
// kept for a page whose stylesheet has not named one.
export const GLOBE_COLOURS=Object.freeze({ground:'#52776d',building:'#9ab8c2',tall:'#c0d8e0',unknown:'#bea983',mast:'#ffbd50',site:'#ffce61',
  route:'#4be0f2',probe:'#52edfd',direct:'#57e6ff',blocked:'#f5a18c',reflection:'#f49cd7',sky:'#23343f'});
// What the key names, each in the colour it is drawn in.
export const GLOBE_KEY=Object.freeze([['지면','ground'],['건물','building'],['높이 미상','unknown'],['지상국','site'],['항공기와 링크','probe'],
  ['반사 경로','reflection']]);

function surface(C,scene,area) {
  const {rows,cols,bounds:[w,s,e,n],terrain_m:heights}=area;
  const xyz=new Float64Array(rows*cols*3),indices=[];
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++) {
    const k=j*cols+i;
    const p=C.Cartesian3.fromDegrees(w+i*(e-w)/(cols-1),n-j*(n-s)/(rows-1),heights[k]??0);
    C.Cartesian3.pack(p,xyz,k*3);
    if(i && j) {
      for(const tri of [[k-cols-1,k-1,k],[k-cols-1,k,k-cols]]) {
        if(tri.every(v=>Number.isFinite(heights[v])))indices.push(...tri);
      }
    }
  }
  if(!indices.length)return 0;
  const mesh=new C.Geometry({attributes:{position:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.DOUBLE,
    componentsPerAttribute:3,values:xyz})},indices:new Uint16Array(indices),primitiveType:C.PrimitiveType.TRIANGLES,
    boundingSphere:C.BoundingSphere.fromVertices(xyz)});
  C.GeometryPipeline.computeNormal(mesh);
  scene.primitives.add(new C.Primitive({geometryInstances:new C.GeometryInstance({geometry:mesh,attributes:{
    color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(GLOBE_COLOURS.ground))}}),
    appearance:new C.PerInstanceColorAppearance({translucent:false}),asynchronous:false,allowPicking:false}));
  return indices.length/3;
}

function buildings(C,scene,area) {
  const instances=[],hierarchy=ring=>C.Cartesian3.fromDegreesArray(ring.slice(0,-1).flat());
  const objects=[...area.outlines].sort((a,b)=>(b.height_m??0)-(a.height_m??0));
  for(const building of objects.slice(0,2400)) {
    const [outer,...holes]=building.rings;
    if(!outer || outer.length<4)continue;
    const ground=elevation(area,...outer[0]);
    if(ground===null)continue;
    const known=Number.isFinite(building.height_m);
    const polygon=new C.PolygonHierarchy(hierarchy(outer),holes.filter(r=>r.length>=4).map(r=>new C.PolygonHierarchy(hierarchy(r))));
    const geometry=new C.PolygonGeometry({polygonHierarchy:polygon,height:ground+.4,
      extrudedHeight:known?ground+Math.max(.5,building.height_m):undefined,
      vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT});
    const color=known?(building.height_m>=60?GLOBE_COLOURS.tall:GLOBE_COLOURS.building):GLOBE_COLOURS.unknown;
    instances.push(new C.GeometryInstance({geometry,attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(color))}}));
  }
  const primitive=instances.length && scene.primitives.add(new C.Primitive({geometryInstances:instances,
    appearance:new C.PerInstanceColorAppearance({translucent:false}),allowPicking:false}));
  return {primitive,count:instances.length};
}

// The stations, the corridor, the receiving point and the link, in two collections of their own: they are drawn again
// whenever the design changes, the ground and the buildings are not. `animate` moves the link's pulses (none without a link).
function stations(C,scene,area,sites,settings,model) {
  const lines=scene.primitives.add(new C.PolylineCollection());
  const points=scene.primitives.add(new C.PointPrimitiveCollection());
  const at=(xy,h)=>{const z=elevation(area,...xy);return z===null?null:C.Cartesian3.fromDegrees(...xy,z+h);};
  const line=(positions,color,width=2)=>{if(positions.every(Boolean))lines.add({positions,width,
    material:C.Material.fromType('Color',{color:C.Color.fromCssColorString(color)})});};
  const dot=(position,color,size)=>{if(position)points.add({position,pixelSize:size,color:C.Color.fromCssColorString(color),
    outlineWidth:1,outlineColor:C.Color.BLACK});};
  for(const site of sites) {
    const xy=[site.lon,site.lat],top=at(xy,site.height_m);
    line([at(xy,0),top],GLOBE_COLOURS.mast,3);dot(top,GLOBE_COLOURS.site,10);
  }
  const route=settings.route||[];
  if(route.length>1)line(route.map(xy=>at(xy,settings.altitude_m)),GLOBE_COLOURS.route);
  if(settings.probe)dot(at(settings.probe,settings.altitude_m),GLOBE_COLOURS.probe,11);
  if(!model)return {lines,points,animate:null};
  const xyz=([lon,lat,height])=>C.Cartesian3.fromDegrees(lon,lat,height);
  const pulses=[model.direct,...model.reflections].map((path,index)=>{
    const color=C.Color.fromCssColorString(index?GLOBE_COLOURS.reflection:path.blocked?GLOBE_COLOURS.blocked:GLOBE_COLOURS.direct);
    const material=path.blocked||index?C.Material.fromType('PolylineDash',{color:color.withAlpha(.85),dashLength:16}):
      C.Material.fromType('Color',{color:color.withAlpha(.88)});
    lines.add({positions:path.points.map(xyz),width:index?2.5:3,material});
    if(index)dot(xyz(path.points[1]),GLOBE_COLOURS.reflection,7);
    else if(path.blocked&&path.stop>0)dot(xyz(propagationFrame(path,path.stop).head),GLOBE_COLOURS.blocked,9);
    const head=points.add({position:xyz(path.points[0]),pixelSize:13,show:false,color:C.Color.WHITE,disableDepthTestDistance:Infinity,
      outlineColor:color,outlineWidth:3});
    const trail=lines.add({show:false,width:9,material:C.Material.fromType('PolylineGlow',{color,glowPower:.19})});
    return {path,head,trail};
  });
  return {lines,points,animate:travel=>{
    for(const {path,head,trail} of pulses) {
      head.show=trail.show=travel!=null;
      if(travel!=null) {
        const frame=propagationFrame(path,travel);
        head.position=xyz(frame.head);trail.positions=frame.trail.map(xyz);
      }
    }
    scene.requestRender();
  }};
}

// Opens the 3D of `area` in `host` (the scene) and returns at once: the scene is drawn as the engine and the area are
// ready, the view's loader standing until then. update({sites,settings,probe}) draws the design again; close() lets the
// scene and its WebGL context go. `credits` are what the frame's 출처 lists while the view is in sight. onStatus(text,
// tone, detail) is told what the studio's state chip should say (a failure of the original buildings).
export function openCommGlobe({document,window,host,area,sites,settings,probe,onStatus=()=>{}}) {
  let style=document.querySelector('link[data-comm-globe-style]');
  if(!style) {
    style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./comm_globe.css',import.meta.url).href;
    style.dataset.commGlobeStyle='';document.head.append(style);
  }
  const el=(tag,css,text)=>{const node=document.createElement(tag);if(css)node.className=css;if(text)node.textContent=text;return node;};
  const mark=(name,size=16,css='adt-icon')=>iconNode(document,name,{size,className:css});
  const tool=(label,icon,css='adt-btn adt-btn--s')=>{
    const node=el('button',css);node.type='button';node.disabled=true;node.append(mark(icon));
    if(label)node.append(el('span',null,label));
    return node;
  };
  const root=el('section','cs-globe'),canvas=el('div','cs-globe-scene');
  root.setAttribute('aria-label',area.name+' 3D 지형과 건물');root.dataset.state='loading';
  // Its tools at the scene's top left, as the map's: the first view, the link's replay, the original buildings.
  const home=tool('','locate','adt-btn adt-btn--s adt-icon-btn');home.title='처음 시점으로';home.setAttribute('aria-label','처음 시점으로');
  const play=tool('전파 경로 재생','start'),native=tool('VWorld 원본 건물','building');
  play.title='수신점 분석 후 재생 가능';native.title='VWorld 원본 건물';native.setAttribute('aria-pressed','false');
  const tools=el('div','cs-map-top cs-globe-tools');tools.setAttribute('role','group');tools.setAttribute('aria-label','3D 도구');
  tools.append(home,play,native);
  // Its key at the bottom left, where the map's legend is: each name in the colour it is drawn in.
  const key=el('div','cs-legend cs-globe-key'),keyItems={};key.setAttribute('role','list');key.setAttribute('aria-label','3D 범례');
  for(const [label,id] of GLOBE_KEY) {
    const swatch=el('i'),item=el('span');swatch.style.setProperty('--swatch',GLOBE_COLOURS[id]);
    item.setAttribute('role','listitem');item.append(swatch,label);key.append(item);keyItems[id]=item;
  }
  // Until the area is drawn the view shows its loader; a failure is one short line in its place.
  const cover=el('div','cs-globe-loading'),loader=el('div','adt-loader');cover.setAttribute('role','status');
  loader.append(mark('cube',48,'adt-icon adt-loader__mark'),el('p','adt-loader__label','3D 지형과 건물 준비 중'),el('div','adt-loader__bar'));
  cover.append(loader);
  // What it credits: Cesium's own block (Cesium keeps writing into it wherever it stands) and the area's sources.
  const credits=el('div','cs-globe-credits'),sources=el('div','cs-globe-sources');
  const lines=[area.sources?.terrain?.attribution,area.sources?.buildings?.attribution].filter(Boolean);
  sources.append(...lines.map(text=>el('p',null,text)));
  root.append(canvas,tools,key,cover);host.append(root);
  let widget,observer,tiles,sketch,closed=false,scene,C,layer=null,cancelReplay=null,input={sites,settings,probe};
  const abort=new AbortController(),signal=abort.signal;
  const fail=(text,detail='')=>{
    if(closed)return;
    root.dataset.state='error';
    const line=el('p','adt-empty cs-globe-fail',text);line.title=detail||text;
    cover.replaceChildren(line);cover.hidden=false;
  };
  const stopReplay=()=>{cancelReplay?.();cancelReplay=null;play.dataset.playing='false';layer?.animate?.(null);};
  // The stations, the corridor, the receiving point and the link, drawn again whenever the design changes.
  const paintStations=()=>{
    if(!scene||closed)return;
    stopReplay();
    if(layer){scene.primitives.remove(layer.lines);scene.primitives.remove(layer.points);}
    const model=replayPaths(area,input.sites,input.settings,input.probe);
    layer={...stations(C,scene,area,input.sites,input.settings,model),model};
    play.disabled=!layer.animate;
    if(layer.animate) {
      const timing=model.direct.blocked?'직선 차폐':'직접파 '+Math.round(model.direct.timeNs)+' ns';
      const bounce=model.reflections.length?', 외벽 반사 '+model.reflections.length+'개':'';
      play.title=timing+bounce+', '+(input.settings.service==='adsb'?'항공기 → 지상국':'지상국 → 항공기')+', 느린 재생';
    } else play.title='수신점 분석 후 재생 가능';
    scene.requestRender();
  };
  play.onclick=()=>{
    if(!layer?.animate||closed)return;
    const {model,animate}=layer;
    stopReplay();play.dataset.playing='true';
    const vertices=[model.direct,...model.reflections].flatMap(p=>p.points).map(([x,y,z])=>C.Cartesian3.fromDegrees(x,y,z));
    const link=C.BoundingSphere.fromPoints(vertices);
    scene.camera.lookAt(link.center,new C.HeadingPitchRange(C.Math.toRadians(30),C.Math.toRadians(-68),Math.max(190,link.radius*5)));
    cancelReplay=startReplay(window,document,model,animate,()=>{animate(null);cancelReplay=null;play.dataset.playing='false';});
  };
  // The sky behind the area is the view's own --cs-globe-ground (light or dark with the theme, comm_globe.css), read
  // again when the theme changes while the view is open, and once the stylesheet is in if it was still on its way.
  const sky=()=>{
    const named=window.getComputedStyle?.(root)?.getPropertyValue('--cs-globe-ground')?.trim();
    return (named&&C.Color.fromCssColorString(named))||C.Color.fromCssColorString(GLOBE_COLOURS.sky);
  };
  const onTheme=()=>{if(scene&&!closed){scene.backgroundColor=sky();scene.requestRender();}};
  document.addEventListener?.('aerodt-theme',onTheme);
  if(!style.sheet)style.addEventListener?.('load',onTheme,{once:true});
  const close=()=>{if(closed)return;closed=true;abort.abort();cancelReplay?.();observer?.disconnect();
    document.removeEventListener?.('aerodt-theme',onTheme);releaseWidgetContext(widget);root.remove();};
  async function start() {
    const res=await window.fetch('/api/v1/comm-studio/globe',{signal});
    if(!res.ok)throw Error('3D 지도 설정 확인 실패');
    const config=await res.json();
    const baseUrl=window.Cesium&&window.CESIUM_BASE_URL || config.engine_base_url;
    const styleUrl=baseUrl+'Widgets/widgets.css';
    await Promise.all([loadStartupEngine({document,scope:window,baseUrl,signal}),
      [...document.styleSheets].some(s=>s.href===new URL(styleUrl,document.baseURI).href)?null:loadStartupStylesheet({document,url:styleUrl,signal})]);
    if(closed)return;
    C=window.Cesium;
    widget=new C.CesiumWidget(canvas,{baseLayer:false,globe:false,skyBox:false,skyAtmosphere:false,scene3DOnly:true,
      shouldAnimate:false,requestRenderMode:true,maximumRenderTimeChange:Infinity,
      showRenderLoopErrors:false,creditContainer:credits,msaaSamples:2});
    paceWidget(widget);
    widget.resolutionScale=Math.min(1.5,window.devicePixelRatio||1);
    scene=widget.scene;scene.fog.enabled=false;scene.backgroundColor=sky();
    if(scene.sun)scene.sun.show=false;
    if(scene.moon)scene.moon.show=false;
    const [w,s,e,n]=area.bounds,lon=(w+e)/2,lat=(s+n)/2;
    const target=C.Cartesian3.fromDegrees(lon,lat,elevation(area,lon,lat)??0);
    const local=C.Transforms.eastNorthUpToFixedFrame(target);
    const direction=C.Matrix4.multiplyByPointAsVector(local,new C.Cartesian3(.45,.3,-.84),new C.Cartesian3());
    scene.light=new C.DirectionalLight({direction:C.Cartesian3.normalize(direction,direction),intensity:1.8});
    const radius=Math.max((e-w)*111320*Math.cos(lat*Math.PI/180),(n-s)*111320);
    const camera=scene.screenSpaceCameraController;
    camera.minimumZoomDistance=10;camera.maximumZoomDistance=radius*4;camera.enableLook=false;
    home.onclick=()=>{
      const aspect=canvas.clientWidth/Math.max(1,canvas.clientHeight);
      const range=radius*Math.max(1.5,aspect*.93,1/aspect);
      scene.camera.lookAt(target,new C.HeadingPitchRange(C.Math.toRadians(18),C.Math.toRadians(-42),range));
      scene.requestRender();
    };
    home.disabled=false;home.onclick();
    const triangles=surface(C,scene,area);
    sketch=buildings(C,scene,area);
    paintStations();
    // How much of the area is drawn is the tooltip of the key's buildings, not a line on the scene.
    keyItems.building.title='분석 지면, 건물 윤곽 '+sketch.count.toLocaleString('ko-KR')+' / '+area.outlines.length.toLocaleString('ko-KR')+'개 표시';
    scene.renderError.addEventListener(()=>fail('3D 장면 오류','다른 보기로 갔다가 3D 다시 열기'));
    const remove=scene.postRender.addEventListener(()=>{
      if(sketch.primitive && !sketch.primitive.ready)return;
      root.dataset.state='ready';root.dataset.triangles=String(triangles);root.dataset.outlines=String(sketch.count);remove();
      cover.hidden=true;
    });
    observer=new window.ResizeObserver(()=>{if(!closed){widget.resize();scene.requestRender();}});observer.observe(canvas);
    native.disabled=!config.vworld_buildings;
    native.title=native.disabled?'VWorld 3D 연결 없음':'VWorld 원본 건물';
    // The original buildings in place of the analysed ones, and back. What it is doing is the button's state and tooltip.
    native.onclick=async()=>{
      if(tiles?.show){
        tiles.show=false;if(sketch.primitive)sketch.primitive.show=true;
        native.setAttribute('aria-pressed','false');native.title='VWorld 원본 건물';scene.requestRender();return;
      }
      native.disabled=true;native.setAttribute('aria-busy','true');native.title='VWorld 원본 3D 타일 연결 중';
      try{
        if(!tiles){const model=await loadVWorldBuildings(C,{scene});if(closed){model.destroy();return;}tiles=scene.primitives.add(model);
          tiles.tileVisible.addEventListener(()=>{if(!closed && tiles.show && tiles.statistics?.numberOfTilesWithContentReady)root.dataset.vworld='visible';});
        }
        tiles.show=true;if(sketch.primitive)sketch.primitive.show=false;native.setAttribute('aria-pressed','true');
        native.title='VWorld 원본 건물, 전파 판정은 분석 구역 입력 기준';scene.requestRender();
      }catch(error){
        if(!closed)onStatus('VWorld 원본 연결 실패','error',['VWorld 원본 연결 실패, 분석 건물 표시 중',String(error?.message??'')].filter(Boolean).join(': '));
      }
      finally{if(!closed){native.disabled=false;native.removeAttribute('aria-busy');}}
    };
    scene.requestRender();
  }
  // One short line in the view; what went wrong in the script's own words is its tooltip.
  start().catch(error=>fail('3D 지도 준비 실패',String(error?.message??'')));
  return {area,credits:lines.length?[sources,credits]:[credits],close,
    update(next){input={...input,...next};paintStations();}};
}
