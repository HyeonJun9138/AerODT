// The looks a model can be shown in: where the light comes from, what it reflects, what stands behind and under it.
// A look is data; makeEnvironment() turns its `env` into the lit room or sky the model reflects (an HDR scene that the
// stage filters into image-based lighting). No picture file is used: every room is built from a few bright panels.
import {SPACE_LOOKS} from './space_sets.js';
export const LOOKS=Object.freeze({
  studio:{label:'스튜디오',env:'room',envIntensity:0.5,key:{color:'#ffffff',intensity:1.25,azimuth:85,elevation:52},
    exposure:0,bloom:.15,reflection:false,shadow:.55,
    backdrop:{dark:['#2a3742','#1a242d','#0d1318'],light:['#e6ecf1','#cfd8df','#b0bdc8']},
    floor:{dark:'#25323d',light:'#dbe2e8',roughness:.92},swatch:'linear-gradient(160deg,#e9eef2,#8fa0ad)'},
  showroom:{label:'쇼룸',env:'showroom',envIntensity:0.38,key:{color:'#fff3e2',intensity:1.1,azimuth:20,elevation:64},
    exposure:0,bloom:.25,reflection:true,shadow:.5,
    backdrop:['#1a2027','#0e1115','#050607'],floor:{color:'#161b21',roughness:.3},swatch:'linear-gradient(160deg,#f5e9d6,#101318 60%)'},
  hangar:{label:'격납고',set:'hangar',env:'hangar',envIntensity:0.55,key:{color:'#eaf2ff',intensity:1.6,azimuth:-25,elevation:36},
    exposure:0,bloom:.2,reflection:false,shadow:.6,
    backdrop:['#69747e','#444d55','#262c32'],floor:{color:'#535c64',roughness:.5},swatch:'linear-gradient(160deg,#dfe9f2,#4a535b)'},
  hangar_night:{label:'야간 정비',set:'hangar_night',env:'night',envIntensity:.48,key:{color:'#ffe0ba',intensity:2.35,azimuth:-45,elevation:43},
    exposure:.15,bloom:.36,reflection:true,shadow:.58,
    backdrop:['#061127','#132240','#101828'],floor:{color:'#202942',roughness:.68},swatch:'linear-gradient(150deg,#153966 42%,#fdb267 45%,#392820 63%,#09162d)'},
  tunnel:{label:'라이트 터널',set:'tunnel',env:'night',envIntensity:1.25,key:{color:'#dceaff',intensity:1.95,azimuth:40,elevation:49},
    exposure:0,bloom:.46,reflection:true,shadow:.48,
    backdrop:['#101630','#0d1425','#01040c'],floor:{color:'#101529',roughness:.18},swatch:'repeating-linear-gradient(115deg,#071734 0 16%,#6cfaff 18%,#07142c 21% 32%,#bd9bff 34%,#060924 37%)'},
  neon:{label:'네온 도시',env:'night',envIntensity:.85,key:{color:'#ccddff',intensity:1.9,azimuth:-28,elevation:34},
    exposure:.2,bloom:.48,reflection:false,shadow:.52,
    backdrop:['#070c29','#424178','#160f36'],floor:{color:'#101528',roughness:.26},swatch:'linear-gradient(125deg,#04cbe6,#1a2b5b 36%,#462652 67%,#f834aa)'},
  daylight:{label:'야외',env:'sky',sky:{turbidity:2.6,rayleigh:1.1,mie:.004},envIntensity:2.0,
    key:{color:'#fff4e2',intensity:4.6,azimuth:95,elevation:46},exposure:-.5,bloom:.1,reflection:false,shadow:.7,
    floor:{color:'#84898d',roughness:.96},swatch:'linear-gradient(180deg,#5d9be0,#cfe3f5 70%,#8a8f93)'},
  sunset:{label:'노을',env:'sky',sky:{turbidity:7,rayleigh:3.2,mie:.006},envIntensity:2.0,
    key:{color:'#ffb072',intensity:6.6,azimuth:100,elevation:9},exposure:-.2,bloom:.3,reflection:false,shadow:.65,
    floor:{color:'#6a625d',roughness:.94},swatch:'linear-gradient(180deg,#35507d,#f2a35c 72%,#4d4541)'},
  night:{label:'야간',env:'night',envIntensity:2.0,key:{color:'#9dc3ff',intensity:1.25,azimuth:80,elevation:55},
    exposure:.2,bloom:.7,reflection:true,shadow:.45,
    backdrop:['#0b1220','#05070c','#020203'],floor:{color:'#07090d',roughness:.28},swatch:'linear-gradient(135deg,#19d3e6,#0a0d14 45%,#e04bd0)'},
  orbit:{label:'궤도',env:'orbit',envIntensity:0.6,key:{color:'#ffffff',intensity:4.6,azimuth:100,elevation:24},
    exposure:0,bloom:.3,reflection:false,shadow:0,space:true,swatch:'radial-gradient(circle at 78% 22%,#fff 0 7%,#02030a 30%)'},
  ...SPACE_LOOKS,
});
export const LOOK_IDS=Object.freeze(Object.keys(LOOKS));
export const DEFAULT_LOOK='studio';
// The look a group of models is first shown in, until the operator picks one.
export const lookForGroup=group=>group==='satellite'?'orbit':DEFAULT_LOOK;

export const TONES=Object.freeze({aces:'ACES',agx:'AgX',neutral:'Neutral'});
export const BACKGROUNDS=Object.freeze({look:'연출',white:'흰색',black:'검정',clear:'투명'});

// A key light's azimuth is counted from the model's nose (the first view stands 38° round from it).
// The numbers a look sets and the operator may then move. Choosing a look sets them again.
export function lookSettings(id){
  const look=LOOKS[id]??LOOKS[DEFAULT_LOOK];
  return {look:LOOKS[id]?id:DEFAULT_LOOK,exposure:look.exposure,environment:look.envIntensity,key:1,azimuth:0,
    shadow:look.shadow,bloom:look.bloom,reflection:look.reflection};
}
export const DEFAULT_SETTINGS=Object.freeze({...lookSettings(DEFAULT_LOOK),softness:.5,occlusion:true,grid:false,
  landscape:'studio',time:'noon',weather:'clear',amount:null,coverage:null,neon:false,altitude:400,spaceRegion:'auto',horizon:0,skyRoll:0,starLight:90,cloudCover:78,
  background:'look',tone:'neutral',fov:32,depth:0,turntable:false,tilt:0,rpm:0,door:false,boarded:false,
  // the landing gear and the control surfaces (airframe_motion.js): on the ground, taxi speed (m/s), turn (deg/s),
  // the taxi light, and the three surface commands (deg)
  ground:true,taxi:0,turn:0,light:false,wiper:'auto',fault:'off',motor:0,stick_roll:0,stick_pitch:0,stick_yaw:0});
// The settings that are a model's pose, not the stage: each model starts from these and they are not remembered.
export const POSE_SETTINGS=Object.freeze({tilt:0,rpm:0,door:false,boarded:false,ground:true,taxi:0,turn:0,light:false,wiper:'auto',fault:'off',motor:0,
  stick_roll:0,stick_pitch:0,stick_yaw:0});

const DEG=Math.PI/180;
// The unit vector toward a light at an azimuth (from +Z toward +X) and an elevation, in the stage's +Y-up frame.
export function direction(azimuthDeg,elevationDeg){
  const a=azimuthDeg*DEG,e=elevationDeg*DEG;
  return [Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)];
}

// A bright panel: a flat box whose colour is its brightness. Values above 1 are kept (the scene is filtered in HDR).
function panel(THREE,scene,{at,size,color='#ffffff',intensity=1}){
  const material=new THREE.MeshBasicMaterial({color:new THREE.Color(color).multiplyScalar(intensity)});
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(...size),material);
  mesh.position.set(...at);scene.add(mesh);
  return mesh;
}
// A closed room seen from inside, its walls lit by one lamp, so the dark side of a model is never pure black.
function room(THREE,scene,{wall='#6c7279',lamp=320,size=[24,12,24]}={}){
  const shell=new THREE.Mesh(new THREE.BoxGeometry(...size),new THREE.MeshStandardMaterial({color:wall,side:THREE.BackSide,roughness:1,metalness:0}));
  shell.position.y=size[1]/2-1.6;scene.add(shell);
  const light=new THREE.PointLight('#ffffff',lamp,0,2);light.position.set(0,size[1]-3,0);scene.add(light);
}
const ROOMS={
  showroom(THREE,scene){
    room(THREE,scene,{wall:'#1d2126',lamp:120});
    for(const z of [-5,0,5])panel(THREE,scene,{at:[0,9.2,z],size:[13,.1,2.2],intensity:16});
    panel(THREE,scene,{at:[-11.6,3,0],size:[.1,5,14],color:'#cfe2ff',intensity:5});
    panel(THREE,scene,{at:[11.6,3,0],size:[.1,5,14],color:'#ffe6c7',intensity:5});
    panel(THREE,scene,{at:[0,2.4,-11.6],size:[16,1.1,.1],intensity:9});
  },
  hangar(THREE,scene){
    room(THREE,scene,{wall:'#7b848c',lamp:520,size:[30,13,30]});
    // The open door: a wall of daylight on one side, and rows of lamps under the roof.
    panel(THREE,scene,{at:[-14.6,4.2,0],size:[.1,9,22],color:'#dcebff',intensity:7});
    for(const x of [-8,0,8])for(const z of [-8,0,8])panel(THREE,scene,{at:[x,10.6,z],size:[1.5,.1,1.5],color:'#fff6e6',intensity:26});
  },
  night(THREE,scene){
    room(THREE,scene,{wall:'#0b0e14',lamp:26});
    panel(THREE,scene,{at:[-11.6,3.4,-2],size:[.1,7,1.1],color:'#18d6ee',intensity:26});
    panel(THREE,scene,{at:[11.6,3.4,2],size:[.1,7,1.1],color:'#f04bd6',intensity:22});
    panel(THREE,scene,{at:[0,9.4,0],size:[5,.1,.9],color:'#ffe2bd',intensity:14});
    panel(THREE,scene,{at:[0,1.6,-11.6],size:[9,.5,.1],color:'#5b83ff',intensity:10});
  },
  // The night outdoors, without the coloured lamps of the studio: a deep blue sky, the glow of the streets from below
  // and the lights of the city round the horizon.
  open_night(THREE,scene,[round,high,low]=['#17233a','#6f8fc4','#d99a5e']){
    scene.background=new THREE.Color(round);
    panel(THREE,scene,{at:[3,11,-2],size:[15,.1,15],color:high,intensity:.42});
    panel(THREE,scene,{at:[0,-6,0],size:[34,.1,34],color:low,intensity:.30});
    for(let i=0;i<18;i++){
      const turn=i*20*DEG,far=13+3*Math.sin(i*2.4);
      panel(THREE,scene,{at:[Math.sin(turn)*far,-1.5+.5*Math.sin(i*5.1),Math.cos(turn)*far],size:[.8,.3+.3*Math.abs(Math.sin(i*1.7)),.8],
        color:i%3?'#ffcf93':'#cfe2ff',intensity:6});
    }
  },
  // A closed sky by night gives back what the streets send up.
  open_glow(THREE,scene){ROOMS.open_night(THREE,scene,['#3a3836','#aaa59d','#c3a07c']);},
  // Under a closed deck: light from everywhere, most from above, nearly without colour.
  open_cloud(THREE,scene,[high,round,ground]=['#dfe4e8','#aeb6bd','#4b4e50']){
    scene.background=new THREE.Color(round);
    panel(THREE,scene,{at:[0,12,0],size:[40,.1,40],color:high,intensity:1.25});
    panel(THREE,scene,{at:[0,-5,0],size:[40,.1,40],color:ground,intensity:1});
  },
  open_dusk(THREE,scene){ROOMS.open_cloud(THREE,scene,['#a99aa3','#8d7f86','#38312f']);},
  orbit(THREE,scene){
    // The sun: small and very bright. The lit Earth below: wide and dim. Nothing else is out there.
    panel(THREE,scene,{at:[9,5.6,7.4],size:[1.3,1.3,.1],intensity:420}).lookAt(0,0,0);
    panel(THREE,scene,{at:[0,-9,0],size:[26,.1,26],color:'#5d8fd6',intensity:.85});
  },
  earthlight(THREE,scene){
    ROOMS.orbit(THREE,scene);
    // Cool diffuse bounce and bright narrow reflections along solar panel edges.
    scene.background=new THREE.Color('#4e5a74');
    panel(THREE,scene,{at:[-9,-3,2],size:[.1,7,17],color:'#9dcfff',intensity:.91});
    panel(THREE,scene,{at:[0,8,-5],size:[17,.1,3],color:'#f4f8ff',intensity:1.45});
  },
};

// The scene a look's model reflects. `sunDirection` is where the look's key light stands (sky looks put the sun there).
export function makeEnvironment(parts,look,sunDirection){
  const {THREE,RoomEnvironment,Sky}=parts;
  if(look.env==='room')return new RoomEnvironment();
  const scene=new THREE.Scene();
  if(look.env==='sky'){
    const sky=makeSky(parts,look,sunDirection);sky.scale.setScalar(60);scene.add(sky);
    // What the ground gives back: without it the underside of a model would reflect a second sky.
    const ground=new THREE.Mesh(new THREE.CircleGeometry(28,48),new THREE.MeshBasicMaterial({color:new THREE.Color(look.floor.color).multiplyScalar(.55)}));
    ground.rotation.x=-Math.PI/2;ground.position.y=-1.2;scene.add(ground);
    return scene;
  }
  ROOMS[look.env]?.(THREE,scene);
  return scene;
}
// The sky model draws a clear noon near white. Its light is brought down so the blue is still blue after the tone curve.
const SKY_GAIN=.5;
export function makeSky({THREE,Sky},look,sunDirection){
  const sky=new Sky(),uniforms=sky.material.uniforms;
  sky.material.fragmentShader=sky.material.fragmentShader.replace(/gl_FragColor\s*=\s*vec4\(\s*retColor\s*,\s*1\.0\s*\)\s*;/,`gl_FragColor=vec4(retColor*${SKY_GAIN.toFixed(2)},1.0);`);
  uniforms.turbidity.value=look.sky.turbidity;uniforms.rayleigh.value=look.sky.rayleigh;
  uniforms.mieCoefficient.value=look.sky.mie;uniforms.mieDirectionalG.value=.82;
  uniforms.sunPosition.value.set(...sunDirection);
  return sky;
}
// The ground fades out at its edge, so it shares the transparent pass with
// glass and flight meshes. Sorting by distance to the floor's centre can
// paint it over the far side of the aircraft as the camera turns.
export function addStageGround(scene,...layers){
  layers.forEach((mesh,i)=>{mesh.renderOrder=i-layers.length;});
  scene.add(...layers);
}

// Reflector reverses the camera's horizontal basis but copies its off-axis
// projection unchanged. Mirror the lens shift too, or a tile samples the
// opposite side of the frame and stretches the texture's edge across the floor.
export function alignFloorReflection(mirror){
  const draw=mirror.onBeforeRender;
  mirror.onBeforeRender=function(renderer,scene,camera,...args){
    const projection=camera.projectionMatrix.elements,shift=projection[8];
    projection[8]=-shift;
    try{return draw.call(this,renderer,scene,camera,...args);}
    finally{projection[8]=shift;}
  };
}

// The flight shader cross-fades solid blades into a separate blur disc.
// The gallery rotates the actual geometry, including the painted tips.
export function showRotorBlades(root,blurName,solid){
  const disc=root.getObjectByName(blurName);
  if(!disc)return;
  disc.visible=false;
  if(!blurName.endsWith('_motion_blur'))return;
  const blades=root.getObjectByName(blurName.replace(/_motion_blur$/,'_blades'));
  if(!blades)return;
  const opaque=material=>{
    if(!material?.transparent||material.opacity!==1||material.alphaMap||material.transmission)return material;
    if(!solid.has(material)){
      const copy=material.clone();
      copy.transparent=false;copy.depthWrite=true;
      solid.set(material,copy);
    }
    return solid.get(material);
  };
  blades.traverse(mesh=>{
    if(mesh.isMesh)mesh.material=Array.isArray(mesh.material)?mesh.material.map(opaque):opaque(mesh.material);
  });
}

export function disposeScene(scene){
  scene?.traverse?.(node=>{
    node.geometry?.dispose?.();
    for(const material of [].concat(node.material??[]))material?.dispose?.();
  });
}
