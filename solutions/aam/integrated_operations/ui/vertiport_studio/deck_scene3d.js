// The deck in real 3D: the page's own 3D engine (Cesium) with no globe, lit, with
// the apron painted the way the map's vertiports are painted and real aircraft
// models during replay. Same interface as the canvas view it replaces
// (set, request, destroy), which stays as the fallback when WebGL or the engine
// is not there. Local axes are x east, y north, z up, in metres.
//
// It is a second WebGL context on the page, so it renders only on request and
// hands its context back when destroyed (see visualization/web/webgl_release.js).
import {boundsOf,dimensionsFor,pointsOf} from './design_model.js';
import {DeckCamera,DECK_CONTROLS,DECK_CLEARANCE_M,abovePitch,aimOf,deckElevation,flightGuide,framePoints,heightAboveDeck,viewOf,VIEWS} from './deck_view3d.js';
import {aircraftVisualFor,aircraftScale} from './aircraft_visuals.js';

const RAD=Math.PI/180;
// The one vertiport the studio's 3D places with the map's layer.
const PORT_ID='studio';
export {VIEWS};

// The drawn deck in the shape the map's apron painter reads (vertiport_paint.js).
export function layoutOf(design,dims=dimensionsFor(design.vehicle_d_m)){
  const [x0,y0,x1,y1]=boundsOf(design,dims),points=pointsOf(design);
  return {schema_version:3,pattern:'row',frame:{latitude:0,longitude:0,altitude_m:0,heading_deg:0},dimensions:dims,
    platform:{corners_m:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],height_m:design.deck_height_m??1,size_m:[x1-x0,y1-y0]},
    fatos:design.fatos.map(f=>({id:f.id,role:f.role,marking:'F',center_m:[f.x,f.y],side:'center',radius_m:dims.fato_radius_m,
      tlof_radius_m:dims.tlof_radius_m,safety_radius_m:dims.fato_radius_m+dims.safety_margin_m})),
    gates:design.stands.map(s=>({id:s.id,marking:s.id,center_m:[s.x,s.y],radius_m:dims.gate_radius_m})),
    chargers:[],boarding_points:[],name_area:null,
    nodes:[...points.values()].map(p=>({id:p.id,kind:p.kind==='stand'?'gate':p.kind==='node'?'junction':'fato',position_m:[p.x,p.y]})),
    edges:design.links.filter(l=>points.has(l.from)&&points.has(l.to)).map(l=>{
      const a=points.get(l.from),b=points.get(l.to);
      return {id:l.id,from:l.from,to:l.to,kind:'spine',length_m:Math.hypot(b.x-a.x,b.y-a.y),width_m:dims.taxiway_width_m,points_m:[[a.x,a.y],[b.x,b.y]]};})};
}
// What has to be rebuilt when it changes; replay frames change none of it.
export const staticKey=(design,options={})=>JSON.stringify([design,options.selected??null,(options.checks??[]).flatMap(c=>c.ids??[])]);

export class DeckScene3d{
  constructor({host,document=globalThis.document,window:win=globalThis.window}){
    Object.assign(this,{host,document,window:win});
    this.design=null;this.options={};this.key='';this.boundsKey='';this.view='iso';this.frame=null;this.disposed=false;
    this.statics=[];this.slots=[];this.pools=new Map();this.rigs=new Map();this.loading=0;
    // What of the box the studio's floating panels cover (setCover); nothing while the 3D stands in a panel of its own.
    this.cover={left:0,right:0,top:0,bottom:0};
    this.container=document.createElement('div');this.container.className='vs-3d vs-3d--scene';
    this.container.setAttribute('aria-label',`3D 미리보기. ${DECK_CONTROLS}`);
    this.credits=document.createElement('div');this.credits.hidden=true;
    host.append(this.container,this.credits);
    this.ready=this.start();
  }
  async start(){
    const [engine,release,paint,ports,memory,pace]=await Promise.all([import('/static/startup_resources.js'),import('/visualization/webgl_release.js'),
      import('/visualization/vertiport_paint.js').catch(()=>null),import('/visualization/vertiport_layer.js').catch(()=>null),
      import('/visualization/memory_class.js').catch(()=>null),import('/visualization/frame_pace.js').catch(()=>null)]);
    await Promise.all([engine.loadStartupEngine({document:this.document}),engine.loadStartupStylesheet({document:this.document})]);
    const C=this.C=globalThis.Cesium;
    if(!C||this.disposed)throw new Error('3D 엔진 사용 불가');
    this.release=release.releaseWidgetContext;this.paint=paint;
    // A phone or tablet browser closes a page that keeps a desktop's buffers (memory_class.js): there the edges are
    // smoothed after the draw instead of with four samples a pixel, and the sun's shadow map is a quarter the size.
    const hand=memory?.handheld?.()?memory.HANDHELD:null;
    const options={globe:false,skyBox:false,skyAtmosphere:false,baseLayer:false,scene3DOnly:true,
      shouldAnimate:false,requestRenderMode:true,maximumRenderTimeChange:Infinity,showRenderLoopErrors:false,
      creditContainer:this.credits,msaaSamples:hand?1:4};
    // The map's own vertiport (vertiport_layer.js) needs entities, so it takes a viewer with every control off.
    // Without that module the deck is drawn here, as before.
    const viewer=ports?.VertiportLayer&&C.Viewer;
    const widget=this.widget=viewer?new C.Viewer(this.container,{...options,animation:false,timeline:false,baseLayerPicker:false,
      geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,
      selectionIndicator:false,vrButton:false}):new C.CesiumWidget(this.container,options);
    pace?.paceWidget(widget);
    const scene=this.scene=widget.scene;
    if(viewer){
      // A sky over the site instead of a flat backdrop: the building reads against it as it does on the map.
      // Its clock stands at midday over the site (0°, 0°), so the sky is the day's, whenever the page is opened.
      try{
        scene.skyAtmosphere=new C.SkyAtmosphere();scene.skyAtmosphere.show=true;
        widget.clock.currentTime=C.JulianDate.fromIso8601('2026-03-20T12:00:00Z');widget.clock.shouldAnimate=false;
      }catch{}
      this.startPort(ports,widget);
    }
    this.enu=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(0,0,0));
    scene.fog.enabled=false;scene.highDynamicRange=false;
    scene.light=new C.DirectionalLight({direction:this.direction(-.42,.36,-.83),intensity:2.4});
    if(hand&&scene.postProcessStages?.fxaa)scene.postProcessStages.fxaa.enabled=true;
    try{scene.shadowMap.enabled=true;scene.shadowMap.softShadows=true;scene.shadowMap.size=hand?hand.shadowMap:2048;scene.shadowMap.maximumDistance=900;scene.shadowMap.darkness=.45;}catch{}
    scene.screenSpaceCameraController.enableInputs=false;
    this.controls=new DeckCamera(scene.canvas,()=>this.applyCamera());
    this.hover=event=>{
      this.window.clearTimeout(this.hoverTimer);
      this.container.title='';
      if(event.buttons||event.type==='pointerleave'||!this.options.aircraft?.length)return;
      const point=new C.Cartesian2(event.offsetX,event.offsetY);
      this.hoverTimer=this.window.setTimeout(()=>{
        this.container.title=scene.pick(point)?.id?.aircraftTitle??'';
      },130);
    };
    scene.canvas.addEventListener('pointermove',this.hover);
    scene.canvas.addEventListener('pointerleave',this.hover);
    this.labels=scene.primitives.add(new C.LabelCollection());
    this.trafficLabels=scene.primitives.add(new C.LabelCollection());
    this.trafficLines=scene.primitives.add(new C.PolylineCollection());
    this.profiles=scene.primitives.add(new C.BillboardCollection());
    this.visibility=()=>{
      if(this.disposed)return;
      const visible=Boolean(this.container.clientWidth&&this.container.clientHeight&&!this.document.hidden);
      widget.useDefaultRenderLoop=visible;
      if(visible){widget.resize();this.request();}
    };
    this.observer=new (this.window.ResizeObserver??class{observe(){}disconnect(){}})(this.visibility);
    this.observer.observe(this.container);
    this.document.addEventListener('visibilitychange',this.visibility);this.visibility();
    this.theme();
    if(this.design)this.request();
    return this;
  }
  // The vertiport as the map draws it: the building under the deck, the lounges, cabinets, edge protection and
  // lamps, all from the layout the server makes of the design (POST /layout). It stands on ground at height 0.
  startPort(ports,viewer){
    const C=this.C,scene=viewer.scene;
    this.port=new ports.VertiportLayer(C,viewer,{groundHeights:async points=>points.map(()=>0),heightAt:()=>0,
      createCanvas:(width,height)=>{const canvas=this.document.createElement('canvas');canvas.width=width;canvas.height=height;return canvas;}});
    this.port.setLabelsVisible(false);
    let frame=0;
    this.portTick=()=>{
      const now=this.window.performance?.now?.()??Date.now();
      if(this.port.tickLights(now/1000))scene.requestRender();
      this.port.tickFacilityDetail(now,++frame);
    };
    scene.preRender.addEventListener(this.portTick);
  }
  placePort(){
    const layout=this.options.layout??null;
    if(!this.port||layout===this.placedLayout)return;
    this.placedLayout=layout;
    if(!layout){this.port.show([]);this.portReady=false;this.key='';this.request();return;}
    const shown=this.port.show([{id:PORT_ID,name:this.design?.name??'',layout}]);
    // Models, textures and the building's parts arrive over the next seconds; draw while they do.
    this.settle();
    Promise.resolve(shown).then(()=>{
      if(this.disposed||this.placedLayout!==layout)return;
      this.portReady=true;this.key='';this.request();this.settle();
    }).catch(()=>{if(!this.disposed){this.portReady=false;this.key='';this.request();}});
  }
  // The ground under a sky, as an image across the whole plane: paving where the building stands (`deck` is the
  // deck's size as a share of the plane), a lighter ring of hard landscape, then the haze the sky meets.
  floor(deck){
    const size=1024,canvas=this.document.createElement('canvas');canvas.width=canvas.height=size;
    const g=canvas.getContext('2d'),r=size/2,inner=Math.min(.45,Math.max(.03,deck*.9));
    const fade=g.createRadialGradient(r,r,0,r,r,r);
    fade.addColorStop(0,'#8f9593');fade.addColorStop(inner,'#959b98');fade.addColorStop(Math.min(.6,inner*2.2),'#aab3b1');
    fade.addColorStop(Math.min(.85,inner*5),'#c3ced3');fade.addColorStop(1,'#d3dfe6');
    g.fillStyle=fade;g.fillRect(0,0,size,size);
    return canvas;
  }
  settle(seconds=8){
    this.window.clearInterval?.(this.settling);
    const until=(this.window.performance?.now?.()??Date.now())+seconds*1000;
    this.settling=this.window.setInterval?.(()=>{
      if(this.disposed||(this.window.performance?.now?.()??Date.now())>until){this.window.clearInterval(this.settling);return;}
      this.scene?.requestRender();
    },200);
  }
  css(name,fallback){return this.window.getComputedStyle?.(this.host).getPropertyValue(name)?.trim()||fallback;}
  colour(name,fallback,alpha=1){
    try{return this.C.Color.fromCssColorString(this.css(name,fallback)).withAlpha(alpha);}catch{return this.C.Color.fromCssColorString(fallback).withAlpha(alpha);}
  }
  theme(){if(!this.scene)return;this.scene.backgroundColor=this.colour('--vs-ground','#0f161b');this.key='';this.request();}
  direction(x,y,z){const C=this.C;return C.Cartesian3.normalize(C.Matrix4.multiplyByPointAsVector(this.enu,new C.Cartesian3(x,y,z),new C.Cartesian3()),new C.Cartesian3());}
  world(x,y,z){const C=this.C;return C.Matrix4.multiplyByPoint(this.enu,new C.Cartesian3(x,y,z),new C.Cartesian3());}
  matrix(x,y,z,headingDeg=0,scale){
    const C=this.C,local=C.Matrix4.fromTranslationQuaternionRotationScale(new C.Cartesian3(x,y,z),
      C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Z,-headingDeg*RAD),scale??new C.Cartesian3(1,1,1));
    return C.Matrix4.multiply(this.enu,local,new C.Matrix4());
  }
  set(design,options={}){
    if(this.design!==design||this.options.replay!==options.replay||this.options.layout!==options.layout)
      this.fitPoints=framePoints(design,options.replay,options.layout);
    if(this.design!==design||this.options.selected!==options.selected||this.options.checks!==options.checks)this.dirty=true;
    this.design=design;this.options=options;this.request();
  }
  setView(view){this.view=view;this.controls?.preset(view);this.look(view,true);}
  // What of the box the studio's floating panels cover, in pixels from each edge, while this 3D is the scene: the deck is
  // framed into the rest (DESIGN.md "바깥과 안": the scene is not hidden behind the GUI). Nothing covers a panel's 3D.
  setCover(cover){
    const next={left:0,right:0,top:0,bottom:0,...(cover??{})};
    if(['left','right','top','bottom'].every(side=>Math.round(next[side])===Math.round(this.cover[side])))return;
    this.cover=next;this.request();
  }
  request(){
    if(!this.scene||this.frame!=null||this.disposed||!this.widget.useDefaultRenderLoop)return;
    this.frame=this.window.requestAnimationFrame(()=>{this.frame=null;if(!this.disposed)this.draw();});
  }
  // Frames the deck in the box as it is now, wide or tall, from the angle the operator looks from (a preset's, until
  // they turn it), in the part the panels leave. Asked again whenever the box or what covers it changes.
  look(view=this.view,force=false){
    if(!this.scene||!this.design)return;
    const camera=this.scene.camera,width=this.container.clientWidth,height=this.container.clientHeight;
    if(!width||!height)return;
    const {left,right,top,bottom}=this.cover,key=[width,height,left,right,top,bottom].map(Math.round).join('x');
    if(!force&&key===this.boundsKey&&this.fitted===this.fitPoints)return;
    const preset=VIEWS[view]??VIEWS.iso;
    const angle=this.controls?{yaw:this.controls.yaw,pitch:this.controls.pitch}:{yaw:preset.heading,pitch:-preset.pitch};
    this.fit=viewOf(this.design,width,height,{points:this.fitPoints,fov:camera.frustum.fov,camera:angle,cover:this.cover});
    this.boundsKey=key;this.fitted=this.fitPoints;this.applyCamera();
  }
  applyCamera(){
    if(!this.fit||!this.controls)return;
    const controls=this.controls,range=Math.max(6,this.fit.range/controls.zoom);
    const metres=controls.metresPerPixel=range/this.fit.focal,sy=this.fit.shift?.y??0;
    const centre=this.fit.centre.map((v,i)=>v+controls.offset[i]);
    // The camera stays over the deck's surface: zoomed in or panned down on a raised deck it would otherwise look at
    // the slab from under it. It tilts down just enough instead (counting what it looks at being set off for the panels).
    const pitch=Math.max(controls.pitch,abovePitch(centre[2]-Math.abs(sy)*metres,range,this.height()+DECK_CLEARANCE_M));
    // It looks at a point set off so that the deck's middle stands in the middle of what the panels leave in sight.
    const aim=aimOf({...this.fit,centre},{yaw:controls.yaw,pitch},range);
    this.scene.camera.lookAt(this.world(...aim),new this.C.HeadingPitchRange(controls.yaw*RAD,-pitch*RAD,range));
    this.scene.requestRender();
  }
  height(){return deckElevation(this.design);}

  draw(){
    const design=this.design;if(!design||!this.scene)return;
    this.placePort();
    if(this.dirty||!this.key){
      this.dirty=false;
      const key=staticKey(design,this.options);
      if(key!==this.key){this.key=key;this.rebuild();}
    }
    this.look();this.fleet();this.scene.requestRender();
  }
  rebuild(){
    const C=this.C,scene=this.scene,design=this.design,dims=dimensionsFor(design.vehicle_d_m),[x0,y0,x1,y1]=boundsOf(design,dims);
    for(const primitive of this.statics)scene.primitives.remove(primitive);
    this.statics=[];this.labels.removeAll();
    this.deckBounds=[x0,y0,x1,y1];
    const z=this.height(),flagged=new Set((this.options.checks??[]).flatMap(c=>c.ids??[])),selected=this.options.selected,points=pointsOf(design);
    const cx=(x0+x1)/2,cy=(y0+y1)/2,w=x1-x0,d=y1-y0,solid=[],format=C.PerInstanceColorAppearance.VERTEX_FORMAT;
    const tint=(colour,geometry,matrix)=>solid.push(new C.GeometryInstance({geometry,modelMatrix:matrix,attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(colour)}}));
    const box=(x,y,z0,bw,bd,bh,colour,heading=0)=>tint(colour,C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(bw,bd,bh),vertexFormat:format}),this.matrix(x,y,z0+bh/2,heading));
    const disc=(x,y,z0,r,t,colour)=>tint(colour,new C.CylinderGeometry({length:t,topRadius:r,bottomRadius:r,slices:56,vertexFormat:format}),this.matrix(x,y,z0+t/2));
    const c=(name,fallback,alpha)=>this.colour(name,fallback,alpha);
    // Ground, what the deck stands on, the slab.
    const groundSize=Math.max(1200,Math.max(w,d)*24);
    // ...and beyond it, out to the horizon, the haze itself, so the sky never shows under the horizon.
    if(this.scene.skyAtmosphere?.show)this.add(new C.Primitive({asynchronous:false,geometryInstances:new C.GeometryInstance({
      geometry:new C.PlaneGeometry({vertexFormat:C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT}),
      modelMatrix:this.matrix(cx,cy,-.08,0,new C.Cartesian3(120000,120000,1)),
      attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#d3dfe6'))}}),
      appearance:new C.PerInstanceColorAppearance({flat:true,translucent:false})}));
    if(this.scene.skyAtmosphere?.show)this.add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.RECEIVE_ONLY,
      // Under a sky: a paved site round the building that fades into the haze at the horizon, lit by the sun
      // and taking the building's shadow.
      geometryInstances:new C.GeometryInstance({
        geometry:new C.PlaneGeometry({vertexFormat:C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat}),
        modelMatrix:this.matrix(cx,cy,-.04,0,new C.Cartesian3(groundSize,groundSize,1))}),
      appearance:new C.MaterialAppearance({translucent:false,closed:false,materialSupport:C.MaterialAppearance.MaterialSupport.TEXTURED,
        material:new C.Material({fabric:{type:'Image',uniforms:{image:this.floor(Math.max(w,d)/groundSize)}}})})}));
    else this.add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.RECEIVE_ONLY,
      geometryInstances:new C.GeometryInstance({
        geometry:new C.PlaneGeometry({vertexFormat:C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT}),
        modelMatrix:this.matrix(cx,cy,-.04,0,new C.Cartesian3(groundSize,groundSize,1)),
        attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(c('--vs-ground-plane','#18222a'))}}),
      appearance:new C.PerInstanceColorAppearance({flat:true,translucent:false})}));
    // The map's vertiport stands here once it is placed; the plain deck below is what shows until then.
    if(this.portReady){this.rebuildMarks(design,dims,z,flagged,selected);return;}
    if(z>.7&&design.style==='rooftop')box(cx,cy,0,w-3,d-3,z-.7,c('--vs-building','#2a353d'));
    else if(z>.7&&design.style==='elevated')for(const [px,py] of [[x0+5,y0+5],[x1-5,y0+5],[x1-5,y1-5],[x0+5,y1-5],[cx,cy]])box(px,py,0,2.6,2.6,z-.7,c('--vs-building','#2a353d'));
    box(cx,cy,z-.7,w,d,.7,c('--vs-deck-side','#5c646b'));
    // A low kerb round the edge reads as a deck rather than a floating sheet.
    for(const [kx,ky,kw,kd] of [[cx,y0+.2,w,.4],[cx,y1-.2,w,.4],[x0+.2,cy,.4,d],[x1-.2,cy,.4,d]])box(kx,ky,z,kw,kd,.35,c('--vs-kerb','#dfe6ea'));
    let painted=false;
    try{
      const apron=this.paint?.paintApron(layoutOf(design,dims),'',(pw,ph)=>{const canvas=this.document.createElement('canvas');canvas.width=pw;canvas.height=ph;return canvas;},
        {maxPixels:2048,maxPixelsPerMetre:14});
      if(apron?.canvas){
        this.add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.RECEIVE_ONLY,geometryInstances:new C.GeometryInstance({
          geometry:new C.PlaneGeometry({vertexFormat:C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat}),
          modelMatrix:this.matrix(apron.origin_m[0]+apron.width_m/2,apron.origin_m[1]+apron.depth_m/2,z+.02,0,new C.Cartesian3(apron.width_m,apron.depth_m,1))}),
          appearance:new C.MaterialAppearance({translucent:false,closed:false,materialSupport:C.MaterialAppearance.MaterialSupport.TEXTURED,
            material:new C.Material({fabric:{type:'Image',uniforms:{image:apron.canvas}}})})}));
        painted=true;
      }
    }catch{painted=false;}
    if(!painted){
      // Plain surfaces when the painter is not available.
      box(cx,cy,z,w,d,.02,c('--vs-deck','#8f938f'));
      for(const link of design.links){
        const a=points.get(link.from),b=points.get(link.to);if(!a||!b)continue;
        const length=Math.hypot(b.x-a.x,b.y-a.y),heading=Math.atan2(b.x-a.x,b.y-a.y)/RAD;
        box((a.x+b.x)/2,(a.y+b.y)/2,z+.02,dims.taxiway_width_m,length,.03,c('--vs-taxi','#353b3e'),heading);
      }
      for(const fato of design.fatos)disc(fato.x,fato.y,z+.05,dims.fato_radius_m,.04,c('--vs-fato','#4c7896'));
      for(const stand of design.stands)disc(stand.x,stand.y,z+.05,dims.gate_radius_m,.04,c('--vs-stand','#59676f'));
    }
    for(const stand of design.stands)if(stand.charger){
      const at=[stand.x+dims.gate_radius_m*.86,stand.y-dims.gate_radius_m*.86];
      box(at[0],at[1],z,1.5,1.1,2.3,c('--vs-charger','#8aa9b1'));box(at[0],at[1],z+2.3,1.7,1.3,.12,this.colour('--adt-color-status-ok','#3fb37f'));
    }
    this.add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.ENABLED,geometryInstances:solid,
      appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false,closed:true})}));
    this.rebuildMarks(design,dims,z,flagged,selected);
  }
  // What the studio draws over any deck: safety rings, selection, the flight paths and the names of the pads.
  rebuildMarks(design,dims,z,flagged,selected){
    const C=this.C,c=(name,fallback,alpha)=>this.colour(name,fallback,alpha);
    // Rings and paths as lines: safety areas, selection, flight paths.
    const lines=[],line=(positions,colour,width=2)=>lines.push(new C.GeometryInstance({geometry:new C.PolylineGeometry({positions,width,arcType:C.ArcType.NONE,
      vertexFormat:C.PolylineColorAppearance.VERTEX_FORMAT}),attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(colour)}}));
    const ring=(x,y,r,zz,n=72)=>Array.from({length:n+1},(_,i)=>this.world(x+Math.cos(i/n*2*Math.PI)*r,y+Math.sin(i/n*2*Math.PI)*r,zz));
    for(const fato of design.fatos){
      line(ring(fato.x,fato.y,dims.fato_radius_m+dims.safety_margin_m,z+.08),c('--vs-line','#c9d4da',.75),1.5);
      if(selected===fato.id||flagged.has(fato.id))line(ring(fato.x,fato.y,dims.fato_radius_m,z+.12),
        selected===fato.id?this.colour('--adt-color-accent','#45bdf2'):this.colour('--adt-color-status-caution','#e2b23c'),4);
    }
    for(const stand of design.stands)if(selected===stand.id||flagged.has(stand.id))line(ring(stand.x,stand.y,dims.gate_radius_m,z+.12),
      selected===stand.id?this.colour('--adt-color-accent','#45bdf2'):this.colour('--adt-color-status-caution','#e2b23c'),4);
    if(lines.length)this.add(new C.Primitive({asynchronous:false,geometryInstances:lines,appearance:new C.PolylineColorAppearance({translucent:true})}));
    const arrow=(positions,colour,type)=>this.add(new C.Primitive({asynchronous:false,geometryInstances:new C.GeometryInstance({
      geometry:new C.PolylineGeometry({positions,width:type==='PolylineArrow'?5:2,arcType:C.ArcType.NONE,vertexFormat:C.PolylineMaterialAppearance.VERTEX_FORMAT})}),
      appearance:new C.PolylineMaterialAppearance({material:C.Material.fromType(type,type==='PolylineArrow'?{color:colour}:{color:colour,dashLength:18})})}));
    for(const fato of design.fatos){
      const path=inbound=>flightGuide(fato,design.vehicle_d_m,inbound,z).map(p=>this.world(...p));
      if(fato.role!=='takeoff')arrow(path(true),this.colour('--adt-color-status-caution','#e2b23c'),'PolylineDash');
      if(fato.role!=='landing')arrow(path(false),this.colour('--adt-color-status-ok','#3fb37f'),'PolylineArrow');
    }
    const text=this.colour('--adt-color-text-1','#e8eef2'),edge=this.colour('--vs-ground','#0f161b');
    for(const item of [...design.fatos,...design.stands])this.labels.add({position:this.world(item.x,item.y-design.vehicle_d_m*.57,z+.3),text:item.id,font:'600 11px system-ui, sans-serif',
      fillColor:text,outlineColor:edge,outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,horizontalOrigin:C.HorizontalOrigin.CENTER,
      verticalOrigin:C.VerticalOrigin.CENTER});
  }
  add(primitive){this.statics.push(this.scene.primitives.add(primitive));return primitive;}

  // Reuse slots across schedule frames. Grow to the observed fleet, loading
  // two copies at a time; every occupied slot has a visible plan projection
  // until its own GLB is ready, including when the model request fails.
  newSlot(visual){
    const C=this.C;
    const profile=this.profiles.add({image:visual.plan,sizeInMeters:true,show:false});
    const label=this.trafficLabels.add({show:false,font:'600 12px system-ui, sans-serif',
      fillColor:C.Color.WHITE,showBackground:true,backgroundColor:C.Color.fromCssColorString('#19252c').withAlpha(.85),
      backgroundPadding:new C.Cartesian2(4,2),verticalOrigin:C.VerticalOrigin.BOTTOM,pixelOffset:new C.Cartesian2(0,-7)});
    const line=this.trafficLines.add({show:false,width:1.5,material:C.Material.fromType('PolylineDash',{
      color:C.Color.fromCssColorString('#8ec2cd').withAlpha(.8),dashLength:9})});
    return {visual,profile,label,line,model:null,rotor:null,loading:false,failed:false};
  }
  loadRig(visual){
    if(this.rigs.has(visual))return;
    this.rigs.set(visual,null);
    Promise.all([import('/visualization/rotor_spin.js'),
      fetch(visual.assetRoot+'asset.json').then(r=>r.ok?r.json():null)]).then(([module,asset])=>{
      const spec=visual.useFlightRig?asset?.flight_visual?.rotors:asset?.rotors;
      if(this.disposed||!spec)return;
      this.rigs.set(visual,{RotorSpin:module.RotorSpin,spec});
      this.request();
    }).catch(()=>{});
  }
  loadSlot(slot){
    const C=this.C;slot.loading=true;this.loading++;
    this.loadRig(slot.visual);
    C.Model.fromGltfAsync({url:slot.visual.assetRoot+slot.visual.file,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,
      show:false,shadows:C.ShadowMode.ENABLED,environmentMapOptions:{enabled:false},incrementallyLoadTextures:false}).then(model=>{
      if(this.disposed){model.destroy();return;}
      slot.model=this.scene.primitives.add(model);
      model.readyEvent.addEventListener(()=>this.request());
      model.errorEvent.addEventListener(()=>{
        if(this.disposed)return;
        slot.failed=true;model.show=false;this.request();
      });
    }).catch(()=>{slot.failed=true;}).finally(()=>{
      this.loading--;slot.loading=false;this.request();
    });
  }
  fleet(){
    const C=this.C,aircraft=this.options.aircraft??[],d=this.design.vehicle_d_m,z=this.height();
    for(const slot of this.slots)slot.craft=null;
    const counts=new Map();
    for(const craft of aircraft){
      const visual=aircraftVisualFor(craft.id),index=counts.get(visual)??0;
      if(!this.pools.has(visual))this.pools.set(visual,[]);
      const pool=this.pools.get(visual);
      if(index===pool.length){const slot=this.newSlot(visual);pool.push(slot);this.slots.push(slot);}
      pool[index].craft=craft;counts.set(visual,index+1);
    }
    const [x0,y0,x1,y1]=this.deckBounds;
    let readyCount=0;
    const readyTypes=new Set();
    this.slots.forEach(slot=>{
      const {craft,model,visual}=slot,scale=aircraftScale(visual,d);
      if(model)model.show=Boolean(craft)&&!slot.failed;
      slot.profile.show=Boolean(craft)&&!(model?.ready&&!slot.failed);
      const altitude=craft?heightAboveDeck(craft,d):0;
      slot.label.show=slot.line.show=altitude>.5;
      if(!craft)return;
      if(model?.ready&&!slot.failed){readyCount++;readyTypes.add(visual.id);}
      if(slot.lastId!==craft.id){
        slot.lastId=craft.id;slot.pick={aircraftTitle:`${craft.id} (${visual.name})`};
        slot.profile.id=slot.label.id=slot.pick;
      }
      const skid=z+.02+altitude,heading=craft.heading??0;
      if(slot.profile.show){
        slot.profile.position=this.world(craft.x,craft.y,skid+visual.height*scale/2);
        slot.profile.alignedAxis=this.direction(Math.sin(heading*RAD),Math.cos(heading*RAD),0);
        slot.profile.width=visual.frame.width*scale;slot.profile.height=visual.frame.height*scale;
      }
      if(!model&&!slot.loading&&!slot.failed&&this.loading<2)this.loadSlot(slot);
      if(model&&!slot.failed){
        model.scale=scale;model.id=slot.pick;
        // With Y up and X forward Cesium retains +X as the forward axis.
        // Turning +X towards local north puts +Z (starboard) towards east.
        model.modelMatrix=this.matrix(craft.x,craft.y,skid-visual.bottom*scale,heading-90);
        const rig=this.rigs.get(visual);
        if(model.ready&&rig){
          if(!slot.rotor){slot.rotor=new rig.RotorSpin(C,rig.spec);slot.rotor.attach(model);}
          // The schedule carries no shaft RPM. Give the visible blades a
          // display phase on replay time so seeking/pausing is deterministic.
          slot.rotor.angle=craft.state==='stand'?0:((this.options.time??0)*1.7)%(2*Math.PI);
          for(const part of slot.rotor.parts)if(part.turn&&part.startTilt<=0&&part.stopTilt>0)part.angle=slot.rotor.angle;
          slot.rotor.write();
        }
      }
      if(slot.label.show){
        const inside=craft.x>=x0&&craft.x<=x1&&craft.y>=y0&&craft.y<=y1;
        slot.line.positions=[this.world(craft.x,craft.y,inside?z+.1:.1),this.world(craft.x,craft.y,skid)];
        slot.label.position=this.world(craft.x,craft.y,skid+d*.36);
        slot.label.text=`${craft.id} ${Math.round(altitude)} m`;
      }
    });
    if(this.container.dataset.aircraftModels!==String(readyCount))this.container.dataset.aircraftModels=String(readyCount);
    const types=[...readyTypes].sort().join(' ');
    if(this.container.dataset.aircraftTypes!==types)this.container.dataset.aircraftTypes=types;
  }
  destroy(){
    this.disposed=true;
    if(this.frame!=null)this.window.cancelAnimationFrame?.(this.frame);this.frame=null;
    this.observer?.disconnect();this.controls?.detach();
    if(this.hover){
      this.window.clearTimeout(this.hoverTimer);
      this.scene?.canvas.removeEventListener('pointermove',this.hover);
      this.scene?.canvas.removeEventListener('pointerleave',this.hover);
    }
    this.document.removeEventListener('visibilitychange',this.visibility);
    this.window.clearInterval?.(this.settling);
    if(this.portTick)this.scene?.preRender.removeEventListener(this.portTick);
    try{this.port?.destroy();}catch{}
    this.port=null;
    try{this.release?.(this.widget);}catch{}
    this.widget=null;this.scene=null;this.container.remove();this.credits.remove();
  }
}
