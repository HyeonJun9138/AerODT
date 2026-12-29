// Where the rotors of a drawn aircraft are: hub, shaft and radius of each, read off the model as Cesium has placed it.
// Every parent, hinge, mount and scale is in those matrices already, so a duct, a tilting pod or a boom of eighteen reads
// the same way, on the operations map and in the flight room. Which nodes are rotors comes from the library's record.
import {WIDE_EXPOSURE_UNIFORM} from './rotor_spin.js';

const attached=new WeakMap();
const CHANNEL='xyzw';
const COLUMN={x:0,y:4,z:8};

// The rotor nodes of a rig: a RotorObservationPose, a RotorSpin or the plain record {spinning}.
export const rotorNodes=rotors=>(rotors?.legacy??rotors)?.spinning??[];

// A drawn sweep's radius in its own units. The bounding sphere of a flat disc is that of the square round it.
function reach(node){
  let most=0;
  for(const part of node?._runtimeNode?.runtimePrimitives??[])most=Math.max(most,part.boundingSphere?.radius??0);
  return most/Math.SQRT2;
}

function attach(model,nodes){
  const parts=[];
  for(const spec of nodes){
    const node=model.getNode(spec.name)?._runtimeNode;
    if(!node)continue;
    const radius=(spec.blur_node&&reach(model.getNode(spec.blur_node)))||(spec.blade_node&&reach(model.getNode(spec.blade_node)))||0;
    parts.push({name:spec.name,node,radius,column:COLUMN[spec.axis]??COLUMN.y,
      channel:Number.isInteger(spec.exposure_channel)?spec.exposure_channel:null,
      hub:{x:0,y:0,z:0},axis:{x:0,y:0,z:0},radius_m:0});
  }
  return parts;
}

// Hub and unit shaft (ECEF, metres) of every rotor of `nodes`. Valid until the next call for this model. Some files have a
// shaft point down its pylon: it is given away from the ground, the air goes the other way.
export function rotorDisks(C,model,nodes){
  const world=model?.sceneGraph?.computedModelMatrix;
  if(!world||!nodes?.length||!model.getNode)return [];
  let held=attached.get(model);
  if(!held||held.nodes!==nodes)attached.set(model,held={nodes,parts:attach(model,nodes)});
  for(const part of held.parts){
    const m=part.matrix=C.Matrix4.multiply(world,part.node.computedTransform,part.matrix??new C.Matrix4());
    const k=part.column,{hub,axis}=part,scale=Math.hypot(m[k],m[k+1],m[k+2])||1;
    hub.x=m[12];hub.y=m[13];hub.z=m[14];
    const way=(m[k]*hub.x+m[k+1]*hub.y+m[k+2]*hub.z<0?-1:1)/scale;
    axis.x=m[k]*way;axis.y=m[k+1]*way;axis.z=m[k+2]*way;
    part.radius_m=part.radius*scale;
  }
  return held.parts;
}

// How far a rotor's blades are smeared (0 still, 1 at speed), as its own sweep is drawn.
export function rotorSmear(model,channel){
  const uniforms=model?.customShader?.uniforms;
  if(channel==null||!uniforms)return 0;
  return (channel<4?uniforms.u_rotorExposure?.value?.[CHANNEL[channel]]:uniforms[WIDE_EXPOSURE_UNIFORM]?.value?.[channel-4])||0;
}

// The detailed deck under a model: how high it stands over the pavement and how far in from its edge, or nothing. Only the
// nearest decks are drawn so. Judged by the deck's own plane and its own, possibly turned, picture; the height above the
// ellipsoid is never a height above the ground.
export function deckUnder(C,decks,m,local){
  for(const {deck,worldToDeck,turn,painted} of decks?.values()??[]){
    if(!deck?.ready||deck.show===false||!worldToDeck||!painted)continue;
    C.Matrix4.getTranslation(m,local);
    C.Matrix4.multiplyByPoint(worldToDeck,local,local);
    if(local.z<-.45)continue;
    const x=local.x*turn.cos+local.y*turn.sin-painted.origin_m[0];
    const y=local.y*turn.cos-local.x*turn.sin-painted.origin_m[1];
    const margin=Math.min(x,y,painted.width_m-x,painted.depth_m-y);
    if(margin>3)return {height:local.z,margin};
  }
  return null;
}
