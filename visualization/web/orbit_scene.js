// A constellation round the Earth: satellites, the rings they fly on, the links between
// them and to the ground, the stations and the places they image. It draws the frame it is
// handed and holds nothing else: no propagation, no state of its own. Used by the SDC pages
// of the satellite domain (orbit design, operations, target synchronisation), each with its
// own widget, apart from the main map.
//
// The Earth and the sky are the satellite views' one look (space_scene.js), the same as
// on the main map; the page hands in how it is drawn (setSpaceView). The clock's sun is
// the frame's time, so day and night are those of the run.
import {releaseWidgetContext} from './webgl_release.js';
import {SpaceScene} from './space_scene.js';
import {paceWidget} from './frame_pace.js';

// Who runs a satellite's operating functions, and a satellite that has failed.
export const SATELLITE_COLOURS=Object.freeze({sim:'#5cc8f5',em:'#f3b65c',sw:'#b29af5',dead:'#e0705f'});
export const LINK_COLOURS=Object.freeze({isl:'#8fc6e0',ground:'#8fe0b4',active:'#ffffff',fault:'#e0705f'});
const RING_COLOUR='#7f9bb0';
const HOME={longitude:127,latitude:22,height:2.4e7};
const LABEL_LIMIT=48;

// Which links are worth a line: the ones that are up, and the ones cut by a fault.
export function drawnLinks(links=[]){return links.filter(link=>link.available||link.fault);}
export function linkLook(link){
  if(link.fault)return {colour:LINK_COLOURS.fault,alpha:.8,width:1.5};
  if(link.active)return {colour:LINK_COLOURS.active,alpha:.95,width:2.5};
  return {colour:LINK_COLOURS[link.kind]??LINK_COLOURS.isl,alpha:link.kind==='ground'?.7:.32,width:link.kind==='ground'?1.5:1};
}

// The name of the first picked thing that has one: a satellite's point carries its id as a
// string, a station or a target is an entity with an id.
export function pickedId(hits=[]){
  for(const hit of hits){
    const id=typeof hit?.id==='string'?hit.id:hit?.id?.id;
    if(typeof id==='string'&&id)return id;
  }
  return null;
}

export class OrbitScene{
  // `view` is where the camera rests: {longitude, latitude, height} in degrees and metres.
  constructor(C,container,{creditContainer,onPick=()=>{},onStatus=()=>{},view={},covered}={}){
    this.covered=covered;this.earthWaits=0;
    Object.assign(this,{C,container,creditContainer,onPick,onStatus});this.rest={...HOME,...view};
    this.widget=null;this.cleanups=[];this.generation=0;this.space=null;this.spaceView=null;
    this.points=new Map();this.labels=new Map();this.places=[];this.selected=null;this.frame={};
  }
  // How the Earth and the sky are drawn (space_scene.js SPACE_VIEW_DEFAULTS). Kept for
  // a scene still opening.
  setSpaceView(view){
    this.spaceView=view?{...view}:null;
    if(this.space&&this.spaceView){this.space.setView(this.spaceView);this.widget?.scene.requestRender();}
  }
  subsolar(){return this.space?.subsolar()??null;}
  viewCenter(){return this.space?.viewCenter()??null;}
  async show(){
    if(this.widget)return;
    const C=this.C,generation=++this.generation;
    this.onStatus('loading');
    try{
      const widget=this.widget=new C.CesiumWidget(this.container,{baseLayer:false,scene3DOnly:true,shouldAnimate:false,
        requestRenderMode:true,maximumRenderTimeChange:Infinity,showRenderLoopErrors:false,creditContainer:this.creditContainer});
      paceWidget(widget,{covered:()=>this.resting()});
      const scene=widget.scene;
      scene.globe.enableLighting=true;scene.globe.baseColor=C.Color.fromCssColorString('#0d2233');
      scene.screenSpaceCameraController.minimumZoomDistance=2.5e5;
      this.cleanups.push(scene.renderError.addEventListener(()=>{if(generation===this.generation)this.onStatus('error');}));
      // The monthly Earth, the star sky, light, air, clouds and city lights.
      this.space=new SpaceScene(C,widget,{onWarning:()=>{if(generation===this.generation)this.onStatus('imagery_error');}});
      if(this.spaceView)this.space.setView(this.spaceView);
      this.space.enter({tier:'medium'});
      const resize=new ResizeObserver(()=>{widget.resize();scene.requestRender();});resize.observe(this.container);
      this.cleanups.push(()=>resize.disconnect());
      const visibility=()=>{widget.useDefaultRenderLoop=!document.hidden;if(!document.hidden)scene.requestRender();};
      document.addEventListener('visibilitychange',visibility);this.cleanups.push(()=>document.removeEventListener('visibilitychange',visibility));visibility();
      this.lines=scene.primitives.add(new C.PolylineCollection());
      this.dots=scene.primitives.add(new C.PointPrimitiveCollection());
      this.names=scene.primitives.add(new C.LabelCollection());
      this.marks=new C.CustomDataSource('places');
      this.sources=new C.DataSourceDisplay({scene,dataSourceCollection:new C.DataSourceCollection()});
      this.sources.dataSources.add(this.marks);
      this.cleanups.push(scene.preRender.addEventListener((_scene,time)=>this.sources?.update(time)));
      const picker=new C.ScreenSpaceEventHandler(scene.canvas);
      picker.setInputAction(click=>this.onPick(this.pickAt(click.position)),C.ScreenSpaceEventType.LEFT_CLICK);
      this.cleanups.push(()=>picker.destroy());
      this.home();this.onStatus('ready');
      this.setFrame(this.frame);
    }catch{
      if(generation===this.generation){this.close();this.onStatus('error');}
    }
  }
  resting(){return this.earthWaits===0 && this.covered?.()===true;}
  // The widget exists before its first Earth image. Wait for the layer to
  // attach and two drawn frames with no tiles outstanding. Missing imagery
  // must never lock out the editor or a scenario's controls.
  waitForEarth(maxMs=2800){
    const scene=this.widget?.scene;
    if(!scene?.postRender?.addEventListener)return Promise.resolve(false);
    this.earthWaits++;
    return new Promise(resolve=>{
      let ended=false,remove,drawn=false;
      const finish=ready=>{
        if(ended)return;
        ended=true;this.earthWaits--;clearTimeout(timer);remove?.();
        const i=this.cleanups.indexOf(cancel);
        if(i>=0)this.cleanups.splice(i,1);
        resolve(ready);
      };
      const cancel=()=>finish(false),timer=setTimeout(cancel,maxMs);
      this.cleanups.push(cancel);
      Promise.resolve(this.space?.manifestReady).then(()=>{
        if(ended)return;
        if(this.widget?.scene!==scene)return cancel();
        remove=scene.postRender.addEventListener(()=>{
          if(!scene.globe?.tilesLoaded){drawn=false;return;}
          if(drawn)return finish(true);
          drawn=true;scene.requestRender();
        });
        scene.requestRender();
      }).catch(cancel);
    });
  }
  pickAt(position){
    const scene=this.widget.scene;
    const id=pickedId(scene.drillPick(position,8));
    if(id||!this.frame.targets?.length)return id;
    // A translucent footprint at ground level can lose the depth test against the
    // globe in Cesium's pick pass. Intersect only the visible side, then use the
    // same great-circle radius as the access analysis. Named points win above.
    const earth=scene.globe.ellipsoid,point=scene.camera.pickEllipsoid(position,earth);
    if(!point)return null;
    const {latitude,longitude}=earth.cartesianToCartographic(point);
    const rad=Math.PI/180;
    let closest=null,best=Infinity;
    for(const t of this.frame.targets){
      const lat=t.latitude_deg*rad,lon=t.longitude_deg*rad;
      const half=Math.sin((lat-latitude)/2)**2+Math.cos(lat)*Math.cos(latitude)*Math.sin((lon-longitude)/2)**2;
      const distance=2*earth.maximumRadius*Math.asin(Math.min(1,Math.sqrt(half)));
      if(distance<=t.radius_km*1000&&distance<best){closest=t.id;best=distance;}
    }
    return closest;
  }
  // Where home() brings the camera: `view` as the constructor takes it, or nothing for the whole Earth.
  setRest(view){this.rest={...HOME,...(view??{})};}
  home(){
    if(!this.widget)return;
    const C=this.C;
    this.widget.scene.camera.setView({destination:C.Cartesian3.fromDegrees(this.rest.longitude,this.rest.latitude,this.rest.height)});
    this.widget.scene.requestRender();
  }
  colour(css,alpha=1){return this.C.Color.fromCssColorString(css).withAlpha(alpha);}
  // Replaces what is drawn. Anything left out of the frame is left as it was.
  setFrame(frame={}){
    this.frame={...this.frame,...frame};
    if(!this.widget)return;
    const C=this.C,scene=this.widget.scene,held=this.frame;
    if(frame.utc){
      // The day and night line follows the frame's own time, not the wall clock.
      try{this.widget.clock.currentTime=C.JulianDate.fromIso8601(frame.utc);}catch{/* an unreadable time leaves the light where it was */}
    }
    if(frame.stations||frame.targets)this.place(held.stations??[],held.targets??[]);
    if(frame.satellites)this.plot(held.satellites);
    if(frame.satellites||frame.links||frame.rings||frame.stations)this.string(held);
    scene.requestRender();
  }
  place(stations,targets){
    const C=this.C,entities=this.marks.entities;
    entities.removeAll();
    for(const station of stations)entities.add({id:station.id,position:C.Cartesian3.fromDegrees(station.longitude_deg,station.latitude_deg,0),
      point:{pixelSize:9,color:this.colour(LINK_COLOURS.ground),outlineColor:C.Color.BLACK.withAlpha(.6),outlineWidth:1.5},
      label:{text:station.name??station.id,font:'12px "Segoe UI","Malgun Gothic",sans-serif',fillColor:C.Color.WHITE,
        outlineColor:C.Color.BLACK,outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,pixelOffset:new C.Cartesian2(10,-10),
        horizontalOrigin:C.HorizontalOrigin.LEFT}});
    for(const target of targets)entities.add({id:target.id,position:C.Cartesian3.fromDegrees(target.longitude_deg,target.latitude_deg,0),
      ellipse:{semiMajorAxis:target.radius_km*1000,semiMinorAxis:target.radius_km*1000,height:0,
        material:this.colour('#f3d56a',.14),outline:true,outlineColor:this.colour('#f3d56a',.85)},
      label:{text:target.name??target.id,font:'11.5px "Segoe UI","Malgun Gothic",sans-serif',fillColor:this.colour('#f3e3a2'),
        outlineColor:C.Color.BLACK,outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,verticalOrigin:C.VerticalOrigin.BOTTOM}});
  }
  plot(satellites){
    const C=this.C,seen=new Set(),named=satellites.length<=LABEL_LIMIT;
    for(const satellite of satellites){
      seen.add(satellite.id);
      const position=C.Cartesian3.fromArray(satellite.position_ecef_m),chosen=satellite.id===this.selected;
      const css=SATELLITE_COLOURS[satellite.alive===false?'dead':satellite.source]??SATELLITE_COLOURS.sim;
      let point=this.points.get(satellite.id);
      if(!point){point=this.dots.add({id:satellite.id,outlineColor:C.Color.BLACK.withAlpha(.65),outlineWidth:1.5});this.points.set(satellite.id,point);}
      point.position=position;point.color=this.colour(css);
      point.pixelSize=chosen?13:satellite.source&&satellite.source!=='sim'?10:7;
      point.outlineColor=chosen?C.Color.WHITE:C.Color.BLACK.withAlpha(.65);point.outlineWidth=chosen?2.5:1.5;
      let label=this.labels.get(satellite.id);
      if(named||chosen){
        if(!label){label=this.names.add({font:'11px "Segoe UI",sans-serif',outlineColor:C.Color.BLACK,outlineWidth:3,
          style:C.LabelStyle.FILL_AND_OUTLINE,pixelOffset:new C.Cartesian2(9,-9),scaleByDistance:new C.NearFarScalar(8e6,1,6e7,.55)});this.labels.set(satellite.id,label);}
        label.position=position;label.text=satellite.label??satellite.id.replace('SAT-','');label.fillColor=this.colour(css);label.show=true;
      }else if(label)label.show=false;
    }
    for(const [id,point] of [...this.points])if(!seen.has(id)){
      this.dots.remove(point);this.points.delete(id);
      const label=this.labels.get(id);if(label){this.names.remove(label);this.labels.delete(id);}
    }
  }
  // Rings and links are few and change shape every frame: they are drawn afresh.
  string({satellites=[],links=[],rings=[],stations=[]}){
    const C=this.C,at=new Map(satellites.map(satellite=>[satellite.id,C.Cartesian3.fromArray(satellite.position_ecef_m)]));
    for(const station of stations)at.set(station.id,C.Cartesian3.fromDegrees(station.longitude_deg,station.latitude_deg,0));
    this.lines.removeAll();
    for(const ring of rings)this.lines.add({positions:ring.points.map(point=>C.Cartesian3.fromArray(point)),width:1,
      material:C.Material.fromType('Color',{color:this.colour(RING_COLOUR,.38)})});
    for(const link of drawnLinks(links)){
      const a=at.get(link.a),b=at.get(link.b);
      if(!a||!b)continue;
      const look=linkLook(link);
      this.lines.add({positions:[a,b],width:look.width,material:C.Material.fromType('Color',{color:this.colour(look.colour,look.alpha)})});
    }
  }
  select(id){
    this.selected=id??null;
    if(this.frame.satellites)this.setFrame({satellites:this.frame.satellites});
  }
  close(){
    this.generation++;
    for(const cleanup of this.cleanups.splice(0))cleanup?.();
    this.sources?.destroy?.();this.sources=null;this.marks=null;
    this.space?.destroy();this.space=null;
    releaseWidgetContext(this.widget);this.widget=null;
    this.points=new Map();this.labels=new Map();this.lines=this.dots=this.names=null;
  }
}
