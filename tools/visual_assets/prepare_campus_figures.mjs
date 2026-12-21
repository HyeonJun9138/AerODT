// Usage: node prepare_campus_figures.mjs <pinned figure sources> <output directory> <FBX2glTF v0.9.7>
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Accessor,NodeIO} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/core/dist/index.modern.js';
import {ALL_EXTENSIONS} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/extensions/dist/index.modern.js';
import {dedup,prune,resample} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/functions/dist/functions.modern.js';
import {Object3D,Quaternion,Vector3} from '../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js';

const [inputDirectory,outputDirectory,converter]=process.argv.slice(2);
if(!inputDirectory||!outputDirectory||!converter)throw Error('Provide input and output directories and FBX2glTF v0.9.7.');
const python=process.env.PYTHON??fileURLToPath(new URL('../../data/workspace/environment/web_venv/Scripts/python.exe',import.meta.url));
const models=[
  ['ethan','88b282a080bc1d35d17f9b428afdd14404abda84e0f651424db4fa7e1dbb6ce5'],
  ['mei','8f4a07abd526c5bbd06ecedeea939ef493d513deeb49861d26b59a6ab5ae4e36'],
  ['priya','c56dc61a98d803e9cd30885f77fc05a2285494c0634642084d00b232e99fdb51'],
];
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const coordinate=(x,y,z)=>new Vector3(x,y,z);
const orientation=node=>node.getWorldQuaternion(new Quaternion());
const position=node=>node.getWorldPosition(new Vector3());
const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));

function sceneRig(root) {
  const nodes=new Map(),world=new Object3D();
  function attach(src,parent){
    const node=new Object3D();
    node.position.fromArray(src.getTranslation());node.quaternion.fromArray(src.getRotation());node.scale.fromArray(src.getScale());
    parent.add(node);nodes.set(src.getName(),{src,node,rest:node.quaternion.clone()});
    for(const child of src.listChildren())attach(child,node);
  }
  for(const node of root.listScenes()[0].listChildren())attach(node,world);
  world.updateMatrixWorld(true);
  return nodes;
}

function setWorldRotation(node,q){
  node.quaternion.copy(orientation(node.parent).invert().multiply(q));node.updateWorldMatrix(false,true);
}
function pointBone(node,child,from,to){
  const natural=position(child).sub(from).normalize(),goal=to.clone().sub(from).normalize();
  setWorldRotation(node,new Quaternion().setFromUnitVectors(natural,goal).multiply(orientation(node)));
}
function reach(base,hinge,end,target,pole){
  const start=position(base),middle=position(hinge),tip=position(end);
  const a=start.distanceTo(middle),b=middle.distanceTo(tip),axis=target.clone().sub(start);
  const d=clamp(axis.length(),Math.abs(a-b)+.0001,a+b-.0001);axis.normalize();
  const along=(a*a-b*b+d*d)/(2*d);
  const normal=pole.clone().addScaledVector(axis,-axis.dot(pole)).normalize();
  const bend=start.clone().addScaledVector(axis,along).addScaledVector(normal,Math.sqrt(Math.max(0,a*a-along*along)));
  pointBone(base,hinge,start,bend);
  pointBone(hinge,end,position(hinge),start.clone().addScaledVector(axis,d));
}

function closeWalk(doc,walk,hips){
  const channel=walk.listChannels().find(c=>c.getTargetNode()===hips&&c.getTargetPath()==='translation');
  const sampler=channel.getSampler(),values=sampler.getOutput().getArray(),time=sampler.getInput().getArray();
  const stride=Math.hypot(values.at(-3)-values[0],values.at(-1)-values[2]);
  if(stride<.8||stride>2.2)throw Error('Expected one motion-capture walking stride.');
  // The native simulation supplies ground displacement. Keep the within-stride sway and foot lift.
  const source=values.slice(),bind=hips.getTranslation();
  for(let i=0;i<time.length;i++)for(const axis of [0,2]){
    const fraction=(time[i]-time[0])/(time.at(-1)-time[0]);
    values[3*i+axis]+=bind[axis]-source[axis]-fraction*(source[source.length-3+axis]-source[axis]);
  }
  walk.setName('walk');doc.getRoot().listScenes()[0].setExtras({walk_stride_m:stride});
}

function writeClip(doc,name,time,rig,records) {
  const clip=doc.createAnimation(name),buffer=doc.getRoot().listBuffers()[0];
  const clock=doc.createAccessor().setBuffer(buffer).setType(Accessor.Type.SCALAR).setArray(time);
  for(const {src,node} of rig.values()){
    const record=records.get(node);if(!record)continue;
    for(const [type,array] of Object.entries(record)){
      if(!array.length)continue;
      const data=doc.createAccessor().setBuffer(buffer).setType(type==='rotation'?Accessor.Type.VEC4:Accessor.Type.VEC3)
        .setArray(Float32Array.from(array));
      const sampler=doc.createAnimationSampler().setInterpolation('LINEAR').setInput(clock).setOutput(data);
      clip.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(src).setTargetPath(type).setSampler(sampler));
    }
  }
}

function key(records,node,type){
  const entry=records.get(node)??{rotation:[],translation:[]};records.set(node,entry);
  const values=type==='rotation'?node.quaternion.toArray():node.position.toArray(),track=entry[type];
  if(type==='rotation'&&track.length&&values.reduce((dot,v,i)=>dot+v*track[track.length-4+i],0)<0)
    for(let i=0;i<4;i++)values[i]=-values[i];
  track.push(...values);
}

function pedalClip(doc,rig) {
  const bone=name=>rig.get('mixamorig:'+name).node;
  const records=new Map(),frames=41,time=Float32Array.from({length:frames},(_,i)=>i/(frames-1));
  const hips=bone('Hips'),pelvisY=1.035,seatZ=-.208;
  const limbs=['Left','Right'].map((side,i)=>({
    sign:i?-1:1,
    leg:['UpLeg','Leg','Foot'].map(n=>bone(side+n)),
    arm:['Arm','ForeArm','Hand'].map(n=>bone(side+n)),
    middle:bone(side+'HandMiddle1'),
    fingers:['Index','Middle','Ring','Pinky','Thumb'].map(f=>[1,2,3].map(n=>bone(side+'Hand'+f+n))),
    toe:bone(side+'ToeBase'),
    footOffset:position(bone(side+'ToeBase')).sub(position(bone(side+'Foot'))),
    levelFoot:orientation(bone(side+'Foot')),
  }));
  let maxPedalError=0,maxGripError=0;
  for(const t of time){
    for(const {node,rest} of rig.values())node.quaternion.copy(rest);
    hips.position.set(0,pelvisY,seatZ);hips.updateWorldMatrix(true,true);
    const pitch=(node,angle)=>setWorldRotation(node,new Quaternion().setFromAxisAngle(coordinate(1,0,0),angle).multiply(orientation(node)));
    pitch(bone('Spine'),.34);pitch(bone('Neck'),-.21);
    key(records,hips,'translation');key(records,bone('Spine'),'rotation');key(records,bone('Neck'),'rotation');
    const angle=2*Math.PI*t;
    for(const limb of limbs){
      const {sign,leg,arm,middle,fingers,levelFoot,footOffset,toe}=limb;
      const radius=-sign*.17;
      const pedal=coordinate(sign*.145,.282-radius*Math.sin(angle)+.024,radius*Math.cos(angle));
      const footPitch=new Quaternion().setFromAxisAngle(coordinate(1,0,0),.25+.42*radius*Math.sin(angle)/.17);
      const ankle=pedal.clone().sub(footOffset.clone().applyQuaternion(footPitch));
      reach(...leg,ankle,coordinate(sign*.18,0,1));
      setWorldRotation(leg[2],footPitch.multiply(levelFoot));
      const wrist=coordinate(sign*.263,1.143,.162);
      reach(...arm,wrist,coordinate(sign*.85,-.6,-1));
      pointBone(arm[2],middle,position(arm[2]),coordinate(sign*.266,1.119,.252));
      // The grip runs across the bicycle. Align the knuckles along it, then wrap each finger.
      const palm=position(middle).sub(position(arm[2])).normalize();
      const across=position(fingers[0][0]).sub(position(fingers[3][0])).projectOnPlane(palm).normalize();
      const desired=coordinate(-sign,0,0).projectOnPlane(palm).normalize();
      const twist=Math.atan2(palm.dot(across.clone().cross(desired)),across.dot(desired));
      setWorldRotation(arm[2],new Quaternion().setFromAxisAngle(palm,twist).multiply(orientation(arm[2])));
      for(const [i,[knuckle,second,tip]] of fingers.entries()){
        const thumb=i===4;
        const start=position(knuckle);
        pointBone(knuckle,second,start,start.clone().add(thumb?coordinate(-sign*.55,-.45,.22):coordinate(0,-.86,.48)));
        const bend=position(second);
        pointBone(second,tip,bend,bend.clone().add(thumb?coordinate(-sign*.12,-.45,.69):coordinate(0,-.45,-.9)));
        setWorldRotation(tip,new Quaternion().setFromAxisAngle(coordinate(1,0,0),thumb?.08:.36).multiply(orientation(tip)));
        for(const joint of [knuckle,second,tip])key(records,joint,'rotation');
      }
      maxPedalError=Math.max(maxPedalError,position(toe).distanceTo(pedal));
      maxGripError=Math.max(maxGripError,position(arm[2]).distanceTo(wrist));
      for(const joint of [...leg,...arm])key(records,joint,'rotation');
    }
  }
  if(maxPedalError>.008||maxGripError>.01)throw Error('Unreachable bicycle contacts: '+[maxPedalError,maxGripError]);
  writeClip(doc,'pedal',time,rig,records);
  return {maxPedalError,maxGripError};
}

const birdSources=[
  ['Bird_Sparrow_01.fbx','2d3f92dda12ecc25e4b43a71b2ba667486ecac9f1702e20c1c32d1b724bbd992'],
  ['sparrow_color.tga','f6e28c848a4f0cea68b5c0d2b0d1f97a5ea60b6cfa7093f6337f457f887cc492'],
  ['sparrow_bump.tga','531ed9956337c54f16b4f8dcc75c4ec0623f478a3fe45fea78d3a9b9c97a66be'],
];
for(const [file,sha] of birdSources){
  if(createHash('sha256').update(readFileSync(path.join(inputDirectory,file))).digest('hex')!==sha)
    throw Error('Source checksum mismatch: '+file);
}
const temp=mkdtempSync(path.join(tmpdir(),'aerodt-sparrow-')),intermediate=path.join(temp,'sparrow.glb');
try {
  const result=spawnSync(converter,['--binary','--input',path.resolve(inputDirectory,birdSources[0][0]),'--output',intermediate],{encoding:'utf8'});
  if(result.status!==0)throw Error(result.error?.message??result.stderr);
  const doc=await io.read(intermediate),root=doc.getRoot(),material=root.listMaterials()[0];
  for(const [index,texture] of [material.getBaseColorTexture(),material.getNormalTexture()].entries()){
    const source=path.join(inputDirectory,birdSources[index+1][0]);
    const result=spawnSync(python,['-c','from PIL import Image; import sys; Image.open(sys.argv[1]).save(sys.stdout.buffer,format="PNG")',source],
      {maxBuffer:12*1024*1024});
    if(result.status!==0)throw Error(result.stderr.toString());
    texture.setImage(new Uint8Array(result.stdout)).setMimeType('image/png').setName(index?'feather_normal':'feather_color');
  }
  material.setAlphaMode('MASK').setAlphaCutoff(.37).setDoubleSided(true).setMetallicFactor(0).setRoughnessFactor(.83);
  const rig=sceneRig(root),records=new Map(),time=Float32Array.from({length:33},(_,i)=>i/32);
  for(const t of time){
    for(const {node,rest} of rig.values())node.quaternion.copy(rest);
    const sweep=Math.sin(t*2*Math.PI),lag=Math.sin(t*2*Math.PI-.36);
    for(const [side,sign] of [['L',1],['R',-1]]){
      const bone=part=>rig.get('sparrow '+side+' '+part).node;
      const aim=(from,to,v)=>{
        const joint=bone(from),start=position(joint);
        pointBone(joint,bone(to),start,start.clone().add(v));key(records,joint,'rotation');
      };
      aim('UpperArm','Forearm',coordinate(sign*.84,sweep*.97,-.29));
      aim('Forearm','Hand',coordinate(sign*.94,.03+lag*1.10,.23));
      aim('Hand','Finger0',coordinate(sign*.83,-.08+lag*.93,-.36));
      // Fold the lower legs against the abdomen in flight, with the toes trailing under the tail.
      aim('Thigh','Calf',coordinate(sign*.12,-.38,.92));
      aim('Calf','HorseLink',coordinate(0,.09,-1));
      aim('HorseLink','Foot',coordinate(0,.4,.93));
      aim('Foot','Toe1',coordinate(sign*.04,.1,-1));
    }
  }
  writeClip(doc,'wingbeat',time,rig,records);
  await doc.transform(prune(),resample(),dedup());
  await io.write(path.join(outputDirectory,'sparrow.glb'),doc);
} finally {
  try{unlinkSync(intermediate);}catch(error){if(error.code!=='ENOENT')throw error;}
  rmdirSync(temp);
}

for(const [name,sha] of models){
  const input=readFileSync(path.join(inputDirectory,name+'_casual.glb'));
  if(createHash('sha256').update(input).digest('hex')!==sha)throw Error('Source checksum mismatch: '+name);
  const doc=await io.readBinary(input),root=doc.getRoot();
  for(const node of root.listNodes())if(node.getMesh()&&!['Body','Hair','Skin_original','Outfit_original'].includes(node.getName()))node.dispose();
  for(const mesh of root.listMeshes()){
    for(const part of mesh.listPrimitives())for(const morph of part.listTargets())morph.dispose();
    mesh.setWeights([]).setExtras({});
  }
  for(const node of root.listNodes())node.setWeights([]);
  for(const material of root.listMaterials())if(material.getAlphaMode()==='BLEND')material.setAlphaMode('MASK').setAlphaCutoff(.33);
  const walk=root.listAnimations().find(a=>a.getName()==='Walk');
  for(const animation of root.listAnimations())if(animation!==walk){
    for(const channel of animation.listChannels())channel.dispose();
    for(const sampler of animation.listSamplers())sampler.dispose();
    animation.dispose();
  }
  for(const channel of walk.listChannels()){
    const type=channel.getTargetPath(),node=channel.getTargetNode(),track=channel.getSampler();
    const rest=type==='rotation'?node.getRotation():type==='translation'?node.getTranslation():node.getScale();
    if(track.getOutput().getArray().every((value,i)=>Math.abs(value-rest[i%rest.length])<.00006)){
      channel.dispose();track.dispose();
    }
  }
  const rig=sceneRig(root);
  closeWalk(doc,walk,rig.get('mixamorig:Hips').src);
  const contacts=pedalClip(doc,rig);
  await doc.transform(prune(),resample(),dedup(),prune());
  await io.write(path.join(outputDirectory,'pedestrian_'+name+'.glb'),doc);
  console.log(name,root.listTextures().length,root.listScenes()[0].getExtras(),contacts);
}
