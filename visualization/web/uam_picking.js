import {airspaceBoundaryOf} from './airspace_layer.js';

export const UAM_PICK_RADIUS_PX = 25;
const MODEL_PICK_WIDTH = UAM_PICK_RADIUS_PX * 2 + 1;
const MAX_CENTRE_PROBES = 3;
// A route's band, the marks of a pad, a floor and what it rests on can lie in line before the aircraft is reached.
const DRILL_LIMIT = 6;

const idOf = picked => typeof picked?.id==='string'?picked.id:picked?.id?.id;
const deckBackground = picked => /^vertiport:[^:]+:(deck|platform|base)$/.test(idOf(picked)??'');
// The band of a route and the marks of a pad (route_layer.js) are seen through, and nothing to press themselves while no
// editor is open. An aircraft in its corridor or on its stand keeps the reach it has anywhere else.
const seenThrough = picked => Boolean(airspaceBoundaryOf(picked)) || /^(link|trunk|way|hub):/.test(idOf(picked)??'');

// Only a visible centre qualifies. This is not a hit test: terrain,
// buildings and the solid cores of neighbouring marks still own depth.
export function overUamBead(C,scene,pointer,entities) {
  const far=entities?.far,r=far?.beadPickRadius;
  if(!(r>0)||!far.commands?.length||!entities.layers?.uam?.visible)return false;
  const project=C.SceneTransforms?.worldToWindowCoordinates;
  if(!project)return false;
  const scratch=far.beadPointer??=new C.Cartesian2();
  for(const item of entities.frameItems){
    const mark=item.billboard;
    if(item.entity.kind!=='uam'||item.lod==='hidden'||mark?.layer!==far||!mark.show||!(mark.shown>.98)||!mark.position)continue;
    const p=project(scene,mark.position,scratch);
    if(p&&(p.x-pointer.x)**2+(p.y-pointer.y)**2<=r*r)return true;
  }
  return false;
}

// CSS/window coordinates match Cesium mouse events, regardless of render scale.
// Only visible UAMs gain slack. Do not create invisible pick geometry or drill
// through buildings: a centre/edge must still win a real depth-tested GPU pick.
export function pickNearbyUam(C, scene, pointer, picked, entityScene, flightLayer) {
  if(picked && !deckBackground(picked) && !seenThrough(picked))return picked;
  const project=C.SceneTransforms?.worldToWindowCoordinates;
  const canvas=scene.canvas,width=canvas?.clientWidth,height=canvas?.clientHeight;
  if(!project || !(width>0&&height>0))return picked;
  const bufferWidth=scene.drawingBufferWidth??width,bufferHeight=scene.drawingBufferHeight??height;
  const nearby=[];
  function rasterPick(p,size,throughDeck=false) {
    const w=Math.max(1,Math.ceil(size*bufferWidth/width)),h=Math.max(1,Math.ceil(size*bufferHeight/height));
    const hit=scene.pick(p,w,h);
    const background=hit=>seenThrough(hit)||(throughDeck&&deckBackground(hit));
    if(!background(hit))return hit;
    // Only skip these known map overlays. Any other geometry stops the search.
    return scene.drillPick(p,DRILL_LIMIT,w,h).find(hit=>!background(hit));
  }
  function consider(position,model,matches) {
    if(!position)return;
    const p=project(scene,position);
    if(!p || !Number.isFinite(p.x+p.y) || p.x<0||p.y<0||p.x>width||p.y>height)return;
    let distance=Math.hypot(p.x-pointer.x,p.y-pointer.y),edge=false;
    const looks=[p];
    if(model?.show && model.ready!==false && model.boundingSphere){
      const sphere=model.boundingSphere,centre=project(scene,sphere.center);
      const metres=scene.camera.getPixelSize(sphere,bufferWidth,bufferHeight);
      if(centre && metres>0){
        // An aircraft is placed by the ground under it, and between the skids of a parked one the deck is seen there:
        // the middle of its hull says whether it is in sight.
        const middle=Math.hypot(centre.x-pointer.x,centre.y-pointer.y);
        edge=middle<=sphere.radius/metres+MODEL_PICK_WIDTH;distance=Math.min(distance,middle);
        if(centre.x!==p.x||centre.y!==p.y)looks.unshift(centre);
      }
    }
    if(distance<=UAM_PICK_RADIUS_PX||edge)nearby.push({looks,distance,matches,edge});
  }
  if(entityScene?.layers?.uam?.visible){
    for(const item of entityScene.frameItems ?? []){
      if(item.entity.kind!=='uam'||item.lod==='hidden'||!(item.point?.show||item.billboard?.show||item.model?.show))continue;
      consider(item.position,item.model,hit=>hit?.id===item.entity.entity_id&&Boolean(hit.primitive)&&
        [item.model,item.point,item.billboard].includes(hit.primitive));
    }
  }
  if(flightLayer?.plan&&flightLayer.visible&&flightLayer.display?.aircraft!==false&&flightLayer.sample?.position){
    const at=flightLayer.sample.position;
    consider(C.Cartesian3.fromDegrees(at.longitude,at.latitude,at.altitude_m),flightLayer.model,hit=>Boolean(flightLayer.pick(hit))&&
      Boolean(hit.primitive)&&(hit.primitive===flightLayer.model||hit.primitive===flightLayer.farMark||
        (C.PointPrimitive&&hit.primitive instanceof C.PointPrimitive)));
  }
  nearby.sort((a,b)=>a.distance-b.distance);
  const edges=[];
  for(const candidate of nearby.slice(0,MAX_CENTRE_PROBES)){
    let hit;
    if(!candidate.looks.some(p=>candidate.matches(hit=rasterPick(p,3))))continue;
    if(candidate.distance<=UAM_PICK_RADIUS_PX)return hit;
    if(candidate.edge)edges.push(candidate.matches);
  }
  if(edges.length){
    // Bounds only avoid unnecessary GPU reads. They are never a hit area:
    // the expanded raster pick must actually touch a visible part of the model.
    const hit=rasterPick(pointer,MODEL_PICK_WIDTH,true);
    if(edges.some(matches=>matches(hit)))return hit;
  }
  return picked;
}
