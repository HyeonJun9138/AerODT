// Landing assist: the reconstructed view for the cabin display (ADR 20261123_uam_landing_assist).
//
// The deck, its markings and the structures the vertiport's twin knows are the map. Over them goes
// what the sensors have said: the observation grid painted on the deck (fresh cells clear, remembered
// cells veiled, cells never seen hatched, obstacle cells tinted), the returns of the last frame as
// points, and each object perception found drawn as a model of its class. The guidance is drawn as
// the vehicle's intent: the path ahead, the pin on the pad, where it would touch down at its present
// drift, and a line to the nearest obstacle. Nothing that no sensor saw is filled in.
//
// The camera is the page's own: a view (behind, above, beside, from the pad) the operator can turn
// and bring nearer with a finger or the mouse; it eases to where it should be every drawn frame.

import {loadVisualModel,visualModelChoice} from './visual_asset_loader.js';
import {keepEnvironmentMapWorkInItsScene} from './environment_map_queue.js';
import {handheld,HANDHELD} from './memory_class.js';
import {paceWidget} from './frame_pace.js';

const BODY_HEIGHT_M=1.4;
const MAX_POINTS=1600;
const GRID_SIZE=64,FRESH_STATE=2,OFF_DECK_STATE=3;
const SENSOR_COLOURS={nose_down:'#3987e5',belly:'#199e70',left:'#c98500',right:'#d55181',vertiport_lidar:'#9085e9'};
const VIEWS={
  chase:{distance:30,height:13,azimuth:0},
  top:{distance:.1,height:78,azimuth:0},
  side:{distance:30,height:4,azimuth:90},
  pad:{distance:0,height:0,azimuth:0},
};
const STATUS_CSS={clear:'#3ccf8e',occupied:'#ff5e48',unconfirmed:'#f0b429'};
const ADVICE_CSS={approach:'#7cc4ff',land:'#3ccf8e',hold:'#f0b429',go_around:'#ff5e48',abort:'#ff5e48',landed:'#3ccf8e'};

function rotation(yawDeg,pitchDeg=0,rollDeg=0){
  const y=yawDeg*Math.PI/180,p=-pitchDeg*Math.PI/180,r=rollDeg*Math.PI/180;
  const cz=Math.cos(y),sz=Math.sin(y),cp=Math.cos(p),sp=Math.sin(p),cr=Math.cos(r),sr=Math.sin(r);
  // Rz(y) * Ry(p) * Rx(r), row-major
  return [
    cz*cp, cz*sp*sr-sz*cr, cz*sp*cr+sz*sr,
    sz*cp, sz*sp*sr+cz*cr, sz*sp*cr-cz*sr,
    -sp,   cp*sr,          cp*cr];
}
const apply=(m,v)=>[m[0]*v[0]+m[1]*v[1]+m[2]*v[2],m[3]*v[0]+m[4]*v[1]+m[5]*v[2],m[6]*v[0]+m[7]*v[1]+m[8]*v[2]];
const multiply=(a,b)=>{const o=new Array(9);for(let r=0;r<3;r++)for(let c=0;c<3;c++)o[3*r+c]=a[3*r]*b[c]+a[3*r+1]*b[3+c]+a[3*r+2]*b[6+c];return o;};

// Where an onboard camera's four corner rays meet the deck (or stop, if they look above it).
export function sensorFootprint(pose,sensor,reach=70){
  const body=[pose.x,pose.y,pose.z+BODY_HEIGHT_M];
  const r=rotation(pose.yaw_deg,pose.pitch_deg,pose.roll_deg);
  const origin=apply(r,sensor.mount_m).map((v,k)=>v+body[k]);
  const m=multiply(r,rotation(sensor.yaw_deg,sensor.pitch_deg,0));
  const th=Math.tan(sensor.fov_deg[0]*Math.PI/360),tv=Math.tan(sensor.fov_deg[1]*Math.PI/360);
  return [[1,th,tv],[1,-th,tv],[1,-th,-tv],[1,th,-tv]].map(corner=>{
    const n=Math.hypot(...corner),d=apply(m,corner.map(v=>v/n));
    const t=d[2]<-1e-3?Math.min(-origin[2]/d[2],reach):reach;
    return [origin[0]+d[0]*t,origin[1]+d[1]*t,Math.max(origin[2]+d[2]*t,.08)];
  });
}

export class LandingRealityView{
  constructor(C,container,{site,sensors=[],assets=[],tagLayer=null,creditContainer=null,onPick=()=>{},sample=()=>null}={}){
    Object.assign(this,{C,container,site,sensors,assets,tagLayer,creditContainer,onPick,sample});
    this.viewName='chase';this.orbit={azimuth:0,zoom:1,height:0};this.layers={points:true,unknown:true,generated:true,sensors:false,truth:false,path:true};this.generatedKey='';this.generatedColumns=null;
    this.frame=null;this.episode=null;this.objects=new Map();this.truthBoxes=new Map();this.tags=new Map();
    this.eye=null;this.target=null;this.pointers=new Map();this.destroyed=false;this.canvasFlip=0;
  }

  start(){
    const C=this.C;
    // The page has the globe's scene too: each scene runs only its own lighting work (environment_map_queue.js).
    keepEnvironmentMapWorkInItsScene(C);
    const viewer=this.viewer=new C.Viewer(this.container,{baseLayer:false,terrainProvider:new C.EllipsoidTerrainProvider(),
      animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,
      navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,scene3DOnly:true,
      shouldAnimate:true,requestRenderMode:false,creditContainer:this.creditContainer??undefined,shadows:true});
    paceWidget(viewer);
    const scene=this.scene=viewer.scene;
    scene.screenSpaceCameraController.enableInputs=false;
    scene.globe.enableLighting=true;scene.globe.showGroundAtmosphere=true;scene.globe.depthTestAgainstTerrain=true;
    scene.skyAtmosphere.show=true;scene.fog.enabled=true;
    scene.highDynamicRange=false;
    // The airframe's outline floods its thin parts when the scene is multisampled; FXAA smooths the edges instead.
    scene.msaaSamples=1;if(scene.postProcessStages?.fxaa)scene.postProcessStages.fxaa.enabled=true;
    // The cascades share one texture twice this size a side: 64 MB at 2048, 16 MB at a handheld page's 1024 (memory_class.js).
    viewer.shadowMap.softShadows=true;viewer.shadowMap.size=handheld()?HANDHELD.shadowMap:2048;viewer.shadowMap.maximumDistance=400;
    // Early afternoon in Seoul: the sun high in the south-west, shadows short and readable.
    viewer.clock.currentTime=C.JulianDate.fromIso8601('2026-11-23T05:10:00Z');viewer.clock.shouldAnimate=false;
    C.ArcGisMapServerImageryProvider.fromUrl('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer')
      .then(provider=>{if(!this.destroyed)viewer.imageryLayers.addImageryProvider(provider);}).catch(()=>{});
    const {latitude,longitude,heading_deg:heading,deck_height_m:height}=this.site;
    const enu=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(longitude,latitude,height));
    const h=heading*Math.PI/180,s=Math.sin(h),c=Math.cos(h);
    // Deck x along the heading, y to its left, z up.
    const turn=C.Matrix4.fromRotationTranslation(new C.Matrix3(s,-c,0,c,s,0,0,0,1));
    this.deck=C.Matrix4.multiply(enu,turn,new C.Matrix4());
    this.deckRotation=C.Matrix4.getMatrix3(this.deck,new C.Matrix3());
    this.up=C.Matrix4.multiplyByPointAsVector(this.deck,new C.Cartesian3(0,0,1),new C.Cartesian3());C.Cartesian3.normalize(this.up,this.up);
    this.buildDeck();this.buildStructures();this.buildGrid();this.buildPoints();this.buildGuides();
    this.loadVehicle();
    this.listen();
    scene.preRender.addEventListener(()=>this.tick());
    return this;
  }

  at(x,y,z){return this.C.Matrix4.multiplyByPoint(this.deck,new this.C.Cartesian3(x,y,z),new this.C.Cartesian3());}
  orientation(yawDeg,pitchDeg=0,rollDeg=0){
    const C=this.C,r=rotation(yawDeg,pitchDeg,rollDeg);
    const local=new C.Matrix3(r[0],r[1],r[2],r[3],r[4],r[5],r[6],r[7],r[8]);
    return C.Quaternion.fromRotationMatrix(C.Matrix3.multiply(this.deckRotation,local,new C.Matrix3()));
  }

  // ---- the map: deck, markings, structures
  buildDeck(){
    const C=this.C,scene=this.scene,pad=this.site,[x0,x1,y0,y1]=pad.deck_bounds_m,height=pad.deck_height_m;
    const instances=[];
    const box=(id,cx,cy,cz,lx,ly,lz,colour)=>instances.push(new C.GeometryInstance({id,
      geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(lx,ly,lz),vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),
      modelMatrix:C.Matrix4.multiplyByTranslation(this.deck,new C.Cartesian3(cx,cy,cz),new C.Matrix4()),
      attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(colour))}}));
    box('deck_slab',(x0+x1)/2,(y0+y1)/2,-.6,x1-x0,y1-y0,1.2,'#a7aaad');
    box('deck_core',(x0+x1)/2,(y0+y1)/2,-height/2-1,x1-x0-8,y1-y0-8,height-2,'#6f7782');
    // Supports along the long sides, so the deck reads as raised.
    for(let x=x0+8;x<x1-4;x+=16)for(const y of [y0+3,y1-3])box(`column_${x}_${y}`,x,y,-height/2,1.6,1.6,height,'#8a9099');
    scene.primitives.add(new C.Primitive({geometryInstances:instances,appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false}),
      asynchronous:false,shadows:C.ShadowMode.ENABLED}));
    const discs=[];
    const disc=(id,cx,cy,radius,colour,z)=>discs.push(new C.GeometryInstance({id,
      geometry:new C.CylinderGeometry({length:.02,topRadius:radius,bottomRadius:radius,slices:96,vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),
      modelMatrix:C.Matrix4.multiplyByTranslation(this.deck,new C.Cartesian3(cx,cy,z),new C.Matrix4()),
      attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(colour))}}));
    disc('fato',0,0,pad.fato_radius_m,'#7d8389',.012);
    disc('tlof',0,0,pad.tlof_radius_m,'#4b5459',.022);
    for(const [k,[nx,ny]] of pad.neighbour_pads.entries()){disc(`fato_n${k}`,nx,ny,pad.fato_radius_m,'#7d8389',.012);disc(`tlof_n${k}`,nx,ny,pad.tlof_radius_m,'#4b5459',.022);}
    scene.primitives.add(new C.Primitive({geometryInstances:discs,appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false}),
      asynchronous:false,shadows:C.ShadowMode.RECEIVE_ONLY}));
    const marks=this.marks=scene.primitives.add(new C.PolylineCollection({modelMatrix:this.deck}));
    const ring=(cx,cy,radius,colour,width,dash=0)=>{
      const steps=96;
      if(!dash){
        const positions=[];for(let k=0;k<=steps;k++){const a=2*Math.PI*k/steps;positions.push(new C.Cartesian3(cx+radius*Math.cos(a),cy+radius*Math.sin(a),.05));}
        marks.add({positions,width,material:C.Material.fromType('Color',{color:C.Color.fromCssColorString(colour)})});return;
      }
      for(let k=0;k<steps;k+=2){
        const a=2*Math.PI*k/steps,b=2*Math.PI*(k+1)/steps;
        marks.add({positions:[new C.Cartesian3(cx+radius*Math.cos(a),cy+radius*Math.sin(a),.05),new C.Cartesian3(cx+radius*Math.cos(b),cy+radius*Math.sin(b),.05)],
          width,material:C.Material.fromType('Color',{color:C.Color.fromCssColorString(colour)})});
      }
    };
    const pads=[[0,0],...pad.neighbour_pads];
    for(const [cx,cy] of pads){
      ring(cx,cy,pad.tlof_radius_m,'#f4f6f8',4);ring(cx,cy,pad.fato_radius_m,'#f4f6f8',3,1);ring(cx,cy,pad.safety_radius_m,'#e7c35a',2,1);
      ring(cx,cy,2.2,'#e7c35a',3);
    }
    // The aiming mark: a 'V' pointing along the heading.
    const v=(a,b)=>marks.add({positions:[new C.Cartesian3(...a,.05),new C.Cartesian3(...b,.05)],width:6,
      material:C.Material.fromType('Color',{color:C.Color.fromCssColorString('#f4f6f8')})});
    v([-3.2,2.2],[1.6,0]);v([1.6,0],[-3.2,-2.2]);
  }
  buildStructures(){
    const C=this.C,instances=[];
    for(const item of this.site.structures){
      const colour=item.id.startsWith('rail')?C.Color.fromCssColorString('#cfe6ef').withAlpha(.45):
        item.id==='pavilion'?C.Color.fromCssColorString('#dfe5ea'):item.id.startsWith('charger')?C.Color.fromCssColorString('#2e7d6b'):C.Color.fromCssColorString('#c4c9ce');
      const [sx,sy]=item.size;
      const geometry=item.kind==='box'
        ?C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(item.size[0],item.size[1],item.size[2]),vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT})
        :new C.CylinderGeometry({length:sy,topRadius:sx,bottomRadius:sx,slices:20,vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT});
      const tall=item.kind==='box'?item.size[2]:sy;
      const local=C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationZ(item.yaw_deg*Math.PI/180),new C.Cartesian3(item.x,item.y,item.base_z+tall/2));
      instances.push(new C.GeometryInstance({id:`structure:${item.id}`,geometry,modelMatrix:C.Matrix4.multiply(this.deck,local,new C.Matrix4()),
        attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(colour)}}));
      if(item.kind==='cylinder'&&item.id.startsWith('pole')){
        const lamp=C.Matrix4.fromTranslation(new C.Cartesian3(item.x,item.y,item.base_z+tall+.2));
        instances.push(new C.GeometryInstance({id:`structure:${item.id}:lamp`,
          geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(.9,.5,.3),vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),
          modelMatrix:C.Matrix4.multiply(this.deck,lamp,new C.Matrix4()),attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#e9edf0'))}}));
      }
    }
    this.structures=this.scene.primitives.add(new C.Primitive({geometryInstances:instances,
      appearance:new C.PerInstanceColorAppearance({flat:false,translucent:true}),asynchronous:false,shadows:C.ShadowMode.ENABLED}));
  }

  // ---- the observation grid on the deck
  buildGrid(){
    const C=this.C,size=64,half=32,z=.08;
    this.gridCanvases=[0,1].map(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=size*8;return canvas;});
    const positions=new Float64Array([-half,-half,z, half,-half,z, half,half,z, -half,half,z]);
    const st=new Float32Array([0,0, 1,0, 1,1, 0,1]);
    const geometry=new C.Geometry({attributes:{
      position:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.DOUBLE,componentsPerAttribute:3,values:positions}),
      st:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.FLOAT,componentsPerAttribute:2,values:st}),
      normal:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.FLOAT,componentsPerAttribute:3,values:new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1])})},
      indices:new Uint16Array([0,1,2,0,2,3]),primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:new C.BoundingSphere(new C.Cartesian3(0,0,0),half*1.5)});
    this.gridMaterial=C.Material.fromType('Image',{image:this.gridCanvases[0],repeat:new C.Cartesian2(1,1)});
    this.grid=this.scene.primitives.add(new C.Primitive({geometryInstances:new C.GeometryInstance({geometry,modelMatrix:this.deck}),
      appearance:new C.MaterialAppearance({material:this.gridMaterial,translucent:true,flat:true,faceForward:true}),
      asynchronous:false,allow3DOnly:true,shadows:C.ShadowMode.DISABLED}));
  }
  paintGrid(paint){
    // Two canvases in turn: a new one is what makes Cesium upload the picture again.
    this.canvasFlip^=1;
    const canvas=this.gridCanvases[this.canvasFlip];
    paint(canvas.getContext('2d'));
    this.gridMaterial.uniforms.image=canvas;
  }

  buildPoints(){
    const C=this.C;
    this.points=this.scene.primitives.add(new C.PointPrimitiveCollection({modelMatrix:this.deck,blendOption:C.BlendOption.TRANSLUCENT}));
    this.pointItems=[];
    for(let k=0;k<MAX_POINTS;k++)this.pointItems.push(this.points.add({position:new C.Cartesian3(0,0,-50),pixelSize:3,show:false,
      color:C.Color.WHITE,disableDepthTestDistance:0}));
  }

  buildGuides(){
    const C=this.C;
    this.guides=this.scene.primitives.add(new C.PolylineCollection({modelMatrix:this.deck}));
    const line=(width,colour,arrow=false)=>this.guides.add({positions:[new C.Cartesian3(0,0,0),new C.Cartesian3(0,0,.1)],width,show:false,
      material:arrow?C.Material.fromType('PolylineArrow',{color:C.Color.fromCssColorString(colour)}):C.Material.fromType('Color',{color:C.Color.fromCssColorString(colour)})});
    this.pathLine=line(18,'#7cc4ff',true);
    this.dropLine=line(2,'#ffffff');
    this.touchRing=line(3,'#ffffff');
    this.clearLine=line(2,'#ff5e48');
    this.footprints=new Map(this.sensors.filter(item=>item.onboard).map(item=>[item.id,line(2,SENSOR_COLOURS[item.id]??'#ffffff')]));
    this.pins=this.scene.primitives.add(new C.BillboardCollection({modelMatrix:this.deck}));
    this.pin=this.pins.add({position:new C.Cartesian3(0,0,3.2),image:this.pinImage('#3ccf8e'),verticalOrigin:C.VerticalOrigin.BOTTOM,
      scale:.5,disableDepthTestDistance:Number.POSITIVE_INFINITY});
    this.pinColour='#3ccf8e';
  }
  pinImage(colour){
    const canvas=document.createElement('canvas');canvas.width=96;canvas.height=128;
    const g=canvas.getContext('2d');
    g.fillStyle='rgba(0,0,0,.35)';g.beginPath();g.ellipse(48,122,16,5,0,0,2*Math.PI);g.fill();
    g.fillStyle=colour;g.strokeStyle='#ffffff';g.lineWidth=6;
    g.beginPath();g.moveTo(48,118);g.bezierCurveTo(20,80,8,62,8,44);g.arc(48,44,40,Math.PI,0);g.bezierCurveTo(88,62,76,80,48,118);g.closePath();g.fill();g.stroke();
    g.fillStyle='#ffffff';g.beginPath();g.arc(48,44,15,0,2*Math.PI);g.fill();
    return canvas;
  }

  // ---- models
  asset(id){return this.assets.find(item=>item.asset_id===id);}
  modelUri(asset,options={}){
    if(!asset)return null;
    const choice=visualModelChoice(asset,options);
    return choice.uri?choice:null;
  }
  // The airframe is authored nose along +X, up +Y: the shared loader says so to Cesium (without it the
  // model stands a quarter turn off its heading, which is how it was first drawn here).
  async loadVehicle(){
    const C=this.C,asset=this.asset('kp2a'),choice=this.modelUri(asset,{flight:true,distant:true});
    if(!choice)return;
    try{
      const model=await loadVisualModel(C,{...asset,uri:choice.uri},'landing:vehicle',C.Matrix4.clone(this.deck),20000,choice.scale);
      if(this.destroyed){model.destroy();return;}
      model.shadows=C.ShadowMode.ENABLED;model.show=true;
      this.vehicle=this.scene.primitives.add(model);
      model.silhouetteColor=C.Color.fromCssColorString('#9bdde8').withAlpha(.8);model.silhouetteSize=1.5;
    }catch{/* the view still works without the airframe */}
  }
  objectVisual(item){
    const C=this.C,viewer=this.viewer;
    const person=this.modelUri(this.asset(['kenney_blocky_person_a','kenney_blocky_person_c','kenney_blocky_person_f'][item.track%3]));
    const aircraft=this.modelUri(this.asset('joby_s4'),{flight:true,distant:true})??this.modelUri(this.asset('kp2a'),{flight:true,distant:true});
    const tone=item.on_fato?'#ff5e48':'#f0b429';
    if(item.class==='person'&&person)
      return viewer.entities.add({id:`object:${item.track}`,model:{uri:person.uri,scale:1.75/2.7,minimumPixelSize:24,silhouetteColor:C.Color.fromCssColorString(tone),silhouetteSize:2}});
    if(item.class==='aircraft'&&aircraft)
      return viewer.entities.add({id:`object:${item.track}`,model:{uri:aircraft.uri,scale:aircraft.scale,minimumPixelSize:24,silhouetteColor:C.Color.fromCssColorString(tone),silhouetteSize:1.5}});
    const colour=item.class==='vehicle'?'#f2c14e':item.class==='debris'?'#e8743b':item.class==='structure'?'#c4c9ce':'#b48cff';
    return viewer.entities.add({id:`object:${item.track}`,box:{dimensions:new C.Cartesian3(1,1,1),material:C.Color.fromCssColorString(colour).withAlpha(.92),
      outline:true,outlineColor:C.Color.fromCssColorString(tone)}});
  }

  // ---- what a frame says
  setEpisode(info){this.episode=info;}
  show(frame,{paint,layers}={}){
    this.frame=frame;if(layers)this.layers={...this.layers,...layers};
    if(!frame||!this.viewer)return;
    if(paint)this.paintGrid(paint);
    this.showPoints(frame);this.showObjects(frame);this.showTruth(frame);this.showGuidance(frame);this.showGenerated(frame);
  }
  // What the generative model estimates for cells nothing is seeing: pale columns, never solid ones.
  // They are an estimate and look like one; the grid on the deck marks the same cells.
  showGenerated(frame){
    const C=this.C,cells=[];
    if(this.layers.generated&&frame.generatedShare){
      for(let k=0;k<frame.state.length&&cells.length<700;k++){
        const s=frame.state[k];
        if(s!==FRESH_STATE&&s!==OFF_DECK_STATE&&frame.generatedShare[k]>=128&&frame.probability[k]<128&&frame.generatedHeight[k]>=3)cells.push(k);
      }
    }
    // Rebuilt only when the cells or their heights change.
    let hash=7;
    for(const k of cells)hash=(hash*31+k*7+frame.generatedHeight[k])%1000003;
    const key=`${cells.length}:${hash}`;
    if(key===this.generatedKey)return;
    this.generatedKey=key;
    if(this.generatedColumns){this.scene.primitives.remove(this.generatedColumns);this.generatedColumns=null;}
    if(!cells.length)return;
    const tint=C.Color.fromCssColorString('#b08cff');
    const instances=cells.map(k=>{
      const ix=k%GRID_SIZE,iy=(k-ix)/GRID_SIZE,x=-GRID_SIZE/2+ix+.5,y=-GRID_SIZE/2+iy+.5;
      const height=Math.max(frame.generatedHeight[k]/10,.3),share=frame.generatedShare[k]/255;
      return new C.GeometryInstance({
        geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(.78,.78,height),vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),
        modelMatrix:C.Matrix4.multiplyByTranslation(this.deck,new C.Cartesian3(x,y,height/2+.1),new C.Matrix4()),
        attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(tint.withAlpha(.16+.3*share))}});
    });
    this.generatedColumns=this.scene.primitives.add(new C.Primitive({geometryInstances:instances,
      appearance:new C.PerInstanceColorAppearance({flat:true,translucent:true}),asynchronous:false,shadows:C.ShadowMode.DISABLED}));
  }
  showPoints(frame){
    const C=this.C,on=this.layers.points,count=on?Math.min(frame.points.length/3,MAX_POINTS):0;
    for(let k=0;k<MAX_POINTS;k++){
      const item=this.pointItems[k];
      if(k>=count){if(item.show)item.show=false;continue;}
      const x=frame.points[3*k],y=frame.points[3*k+1],z=frame.points[3*k+2];
      item.position=new C.Cartesian3(x,y,z+.05);
      // Height above the deck picks the colour: the deck surface cool, anything raised warm.
      const raised=Math.min(Math.max((z-.15)/1.6,0),1);
      item.color=raised>0?C.Color.fromBytes(255,Math.round(210-120*raised),Math.round(90-40*raised),235):C.Color.fromBytes(110,220,255,150);
      item.pixelSize=raised>0?4:2.5;item.show=true;
    }
  }
  showObjects(frame){
    const C=this.C,seen=new Set();
    for(const item of frame.objects){
      if(item.known)continue;
      seen.add(item.track);
      let entry=this.objects.get(item.track);
      if(entry&&entry.klass!==item.class){this.viewer.entities.remove(entry.entity);entry=null;}
      if(!entry){entry={entity:this.objectVisual(item),klass:item.class};this.objects.set(item.track,entry);}
      entry.item=item;
      const e=entry.entity;
      const yaw=item.class==='person'?(Math.atan2(item.vy,item.vx)*180/Math.PI||0):item.yaw_deg;
      if(e.box){
        const height=Math.max(item.height_m,.25);
        e.box.dimensions=new C.Cartesian3(Math.max(item.length_m-.3,.4),Math.max(item.width_m-.3,.4),height);
        e.position=this.at(item.x,item.y,height/2);
      }else{
        e.position=this.at(item.x,item.y,0);
      }
      e.orientation=this.orientation(item.class==='aircraft'?item.yaw_deg:yaw);
    }
    for(const [track,entry] of this.objects)if(!seen.has(track)){this.viewer.entities.remove(entry.entity);this.objects.delete(track);}
  }
  showTruth(frame){
    const C=this.C,on=this.layers.truth,seen=new Set();
    for(const item of on?frame.truth.objects:[]){
      if(item.known)continue;
      seen.add(item.id);
      let e=this.truthBoxes.get(item.id);
      if(!e){e=this.viewer.entities.add({id:`truth:${item.id}`,box:{dimensions:new C.Cartesian3(1,1,1),fill:false,outline:true,outlineColor:C.Color.WHITE.withAlpha(.95)}});this.truthBoxes.set(item.id,e);}
      e.box.dimensions=new C.Cartesian3(item.length_m,item.width_m,Math.max(item.height_m,.2));
      e.position=this.at(item.x,item.y,item.z+Math.max(item.height_m,.2)/2);
      e.orientation=this.orientation(item.yaw_deg);
    }
    for(const [id,e] of this.truthBoxes)if(!seen.has(id)){this.viewer.entities.remove(e);this.truthBoxes.delete(id);}
  }
  showGuidance(frame){
    const g=frame.guidance;
    const colour=STATUS_CSS[g.status]??'#ffffff';
    if(colour!==this.pinColour){this.pin.image=this.pinImage(colour);this.pinColour=colour;}
    const advice=ADVICE_CSS[g.advice]??'#7cc4ff';
    this.pathLine.material.uniforms.color=this.C.Color.fromCssColorString(advice);
  }

  // ---- every drawn frame: the vehicle where it is now, the lines that hang on it, the camera
  tick(){
    const C=this.C,now=this.sample?.();
    if(!now?.pose)return;
    const pose=now.pose;this.pose=pose;
    if(this.vehicle){
      const r=rotation(pose.yaw_deg,pose.pitch_deg,pose.roll_deg);
      const local=C.Matrix4.fromRotationTranslation(new C.Matrix3(r[0],r[1],r[2],r[3],r[4],r[5],r[6],r[7],r[8]),new C.Cartesian3(pose.x,pose.y,pose.z+BODY_HEIGHT_M));
      this.vehicle.modelMatrix=C.Matrix4.multiply(this.deck,local,new C.Matrix4());
    }
    const body=new C.Cartesian3(pose.x,pose.y,pose.z+.4);
    const frame=this.frame,path=this.episode?.path;
    if(this.layers.path&&path?.length&&pose.phase!=='landed'){
      // The path from here: the points ahead of the vehicle, nearest first.
      let start=0,best=Infinity;
      for(let k=0;k<path.length;k++){const d=(path[k][0]-pose.x)**2+(path[k][1]-pose.y)**2+(path[k][2]-pose.z)**2;if(d<best){best=d;start=k;}}
      const ahead=path.slice(start+1,start+40).map(p=>new C.Cartesian3(p[0],p[1],p[2]+.6));
      if(ahead.length>=1){this.pathLine.positions=[new C.Cartesian3(pose.x,pose.y,pose.z+.6),...ahead];this.pathLine.show=true;}
      else this.pathLine.show=false;
    }else this.pathLine.show=false;
    const drift=frame?.guidance?.drift;
    if(drift&&pose.z>.3){
      const tx=drift.touchdown_x,ty=drift.touchdown_y;
      this.dropLine.positions=[body,new C.Cartesian3(tx,ty,.1)];this.dropLine.show=true;
      const ring=[];for(let k=0;k<=40;k++){const a=2*Math.PI*k/40;ring.push(new C.Cartesian3(tx+1.2*Math.cos(a),ty+1.2*Math.sin(a),.12));}
      this.touchRing.positions=ring;this.touchRing.show=true;
    }else{this.dropLine.show=false;this.touchRing.show=false;}
    const near=frame?.guidance?.clearance;
    if(near&&near.distance_m<25){
      this.clearLine.positions=[body,new C.Cartesian3(near.x,near.y,Math.max(near.top_m,.2))];this.clearLine.show=true;
    }else this.clearLine.show=false;
    for(const sensor of this.sensors){
      const line=this.footprints.get(sensor.id);if(!line)continue;
      const state=frame?.sensors?.find(item=>item.id===sensor.id);
      if(!this.layers.sensors||state?.status==='fault'){line.show=false;continue;}
      const corners=sensorFootprint(pose,sensor);
      line.positions=[...corners,corners[0]].map(p=>new C.Cartesian3(...p));line.show=true;
    }
    this.moveCamera(pose);
    this.placeTags();
  }

  // ---- the camera
  setView(name){if(VIEWS[name]){this.viewName=name;this.orbit={azimuth:0,zoom:1,height:0};}}
  resetView(){this.orbit={azimuth:0,zoom:1,height:0};}
  desired(pose){
    const view=VIEWS[this.viewName],zoom=this.orbit.zoom;
    if(this.viewName==='top'){
      // From above the deck. Far out the picture stays on the deck (the vehicle is not over it yet); close in
      // it leans towards the vehicle so that both are in it.
      const a=(this.orbit.azimuth)*Math.PI/180,k=.5*Math.min(1,40/Math.max(Math.hypot(pose.x,pose.y),1e-6));
      return {eye:[pose.x*k,pose.y*k,Math.max(view.height*zoom,pose.z+25)],target:[pose.x*k,pose.y*k,0],up:[Math.cos(a),Math.sin(a),0]};
    }
    if(this.viewName==='pad'){
      // From the deck's edge, low: looking along the deck at what is between the vehicle and the pad.
      const a=(200+this.orbit.azimuth)*Math.PI/180,r=40*zoom;
      return {eye:[r*Math.cos(a),r*Math.sin(a),2.6+this.orbit.height],target:[pose.x*.5,pose.y*.5,(pose.z+1.5)*.35],up:[0,0,1]};
    }
    const yaw=(pose.yaw_deg+180+view.azimuth+this.orbit.azimuth)*Math.PI/180;
    const distance=view.distance*zoom,lift=view.height*zoom+this.orbit.height;
    const body=[pose.x,pose.y,pose.z+1.5];
    // Far out the camera looks at the vehicle; nearer, the look moves towards the pad so that both
    // are in the picture (and the pad is not under the panels along the bottom).
    const toPad=Math.hypot(pose.x,pose.y,pose.z);
    const share=.6*Math.min(Math.max((120-toPad)/95,0),1);
    const look=[body[0]*(1-share),body[1]*(1-share),body[2]*(1-share)];
    return {eye:[body[0]+distance*Math.cos(yaw),body[1]+distance*Math.sin(yaw),body[2]+lift],target:look,up:[0,0,1]};
  }
  moveCamera(pose){
    const C=this.C,want=this.desired(pose),k=this.eye?.18:1;
    this.eye=this.eye?this.eye.map((v,i)=>v+(want.eye[i]-v)*k):want.eye.slice();
    this.target=this.target?this.target.map((v,i)=>v+(want.target[i]-v)*k):want.target.slice();
    this.upLocal=want.up;
    const eye=this.at(...this.eye),target=this.at(...this.target);
    const direction=C.Cartesian3.normalize(C.Cartesian3.subtract(target,eye,new C.Cartesian3()),new C.Cartesian3());
    let up=C.Matrix4.multiplyByPointAsVector(this.deck,new C.Cartesian3(...this.upLocal),new C.Cartesian3());
    const right=C.Cartesian3.normalize(C.Cartesian3.cross(direction,up,new C.Cartesian3()),new C.Cartesian3());
    up=C.Cartesian3.cross(right,direction,new C.Cartesian3());
    this.scene.camera.setView({destination:eye,orientation:{direction,up}});
  }

  // ---- touch and mouse: drag turns the view, two fingers or the wheel bring it nearer, a tap picks
  listen(){
    const canvas=this.scene.canvas,el=this.container;
    el.style.touchAction='none';
    this.handlers={
      down:event=>{el.setPointerCapture?.(event.pointerId);this.pointers.set(event.pointerId,{x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,t:performance.now()});},
      move:event=>{
        const p=this.pointers.get(event.pointerId);if(!p)return;
        if(this.pointers.size===1){
          this.orbit.azimuth-=(event.clientX-p.x)*.3;
          this.orbit.height=Math.min(Math.max(this.orbit.height+(event.clientY-p.y)*.08,-10),40);
        }else if(this.pointers.size===2){
          const [a,b]=[...this.pointers.values()];
          const before=Math.hypot(a.x-b.x,a.y-b.y);
          p.x=event.clientX;p.y=event.clientY;
          const [c,d]=[...this.pointers.values()];
          const after=Math.hypot(c.x-d.x,c.y-d.y);
          if(before>10)this.zoomBy(before/after);
          return;
        }
        p.x=event.clientX;p.y=event.clientY;
      },
      up:event=>{
        const p=this.pointers.get(event.pointerId);this.pointers.delete(event.pointerId);
        if(p&&Math.hypot(event.clientX-p.startX,event.clientY-p.startY)<6&&performance.now()-p.t<400){
          const rect=canvas.getBoundingClientRect();
          this.pick(event.clientX-rect.left,event.clientY-rect.top);
        }
      },
      wheel:event=>{event.preventDefault();this.zoomBy(Math.exp(event.deltaY*.0012));},
      double:()=>this.resetView(),
    };
    el.addEventListener('pointerdown',this.handlers.down);el.addEventListener('pointermove',this.handlers.move);
    el.addEventListener('pointerup',this.handlers.up);el.addEventListener('pointercancel',this.handlers.up);
    el.addEventListener('wheel',this.handlers.wheel,{passive:false});el.addEventListener('dblclick',this.handlers.double);
  }
  zoomBy(factor){this.orbit.zoom=Math.min(Math.max(this.orbit.zoom*factor,.35),3.2);}
  pick(x,y){
    const C=this.C,picked=this.scene.pick(new C.Cartesian2(x,y));
    const id=picked?.id?.id??picked?.id;
    if(typeof id==='string'&&id.startsWith('object:')){
      const track=Number(id.slice(7));this.onPick(this.objects.get(track)?.item??null);return;
    }
    // Tags over objects are buttons too; anything else lets go of the selection.
    this.onPick(null);
  }

  // ---- tags over the objects
  placeTags(){
    const layer=this.tagLayer;if(!layer||!this.frame)return;
    const C=this.C,toWindow=C.SceneTransforms.worldToWindowCoordinates??C.SceneTransforms.wgs84ToWindowCoordinates;
    const live=new Set();
    for(const [track,entry] of this.objects){
      const item=entry.item;if(!item)continue;
      live.add(track);
      let tag=this.tags.get(track);
      if(!tag){
        tag=document.createElement('button');tag.type='button';tag.className='cd-tag';
        tag.addEventListener('click',()=>this.onPick(this.objects.get(track)?.item??null));
        layer.append(tag);this.tags.set(track,tag);
      }
      const where=toWindow(this.scene,this.at(item.x,item.y,Math.max(item.height_m,.4)+1.1));
      if(!where){tag.hidden=true;continue;}
      tag.hidden=false;
      tag.style.transform=`translate(${where.x.toFixed(1)}px,${where.y.toFixed(1)}px) translate(-50%,-100%)`;
      const text=`${item.label} ${item.distance_m.toFixed(1)} m`;
      if(tag.textContent!==text)tag.textContent=text;
      tag.dataset.tone=item.on_fato?'danger':'caution';
      tag.dataset.remembered=item.remembered>.5?'true':'false';
    }
    for(const [track,tag] of this.tags)if(!live.has(track)){tag.remove();this.tags.delete(track);}
  }
  clearObjects(){
    for(const entry of this.objects.values())this.viewer?.entities.remove(entry.entity);
    for(const e of this.truthBoxes.values())this.viewer?.entities.remove(e);
    this.objects.clear();this.truthBoxes.clear();
    for(const tag of this.tags.values())tag.remove();this.tags.clear();
    if(this.generatedColumns){this.scene.primitives.remove(this.generatedColumns);this.generatedColumns=null;}
    this.generatedKey='';
  }
  resize(){this.viewer?.resize();}
  destroy(){
    this.destroyed=true;
    const el=this.container;
    if(this.handlers){el.removeEventListener('pointerdown',this.handlers.down);el.removeEventListener('pointermove',this.handlers.move);
      el.removeEventListener('pointerup',this.handlers.up);el.removeEventListener('pointercancel',this.handlers.up);
      el.removeEventListener('wheel',this.handlers.wheel);el.removeEventListener('dblclick',this.handlers.double);}
    for(const tag of this.tags.values())tag.remove();
    this.viewer?.destroy();this.viewer=null;
  }
}
