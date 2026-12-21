// The one place the Library gets its renderer from. The model page draws with three.js, the same
// version the asset tools check every model with (project_support/environment/visual_assets), named in
// index.html's import map beside the map engine's own address. Nothing is fetched until the page is opened.
const PARTS={
  GLTFLoader:'three/addons/loaders/GLTFLoader.js',
  DRACOLoader:'three/addons/loaders/DRACOLoader.js',
  OrbitControls:'three/addons/controls/OrbitControls.js',
  RoomEnvironment:'three/addons/environments/RoomEnvironment.js',
  EffectComposer:'three/addons/postprocessing/EffectComposer.js',
  RenderPass:'three/addons/postprocessing/RenderPass.js',
  GTAOPass:'three/addons/postprocessing/GTAOPass.js',
  UnrealBloomPass:'three/addons/postprocessing/UnrealBloomPass.js',
  FullScreenQuad:'three/addons/postprocessing/Pass.js',
  Sky:'three/addons/objects/Sky.js',
  Reflector:'three/addons/objects/Reflector.js',
};
const DRACO='three/addons/libs/draco/gltf/';
const DRACO_FALLBACK='https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/libs/draco/gltf/';

let runtime=null;

function dracoPath(){
  try{return import.meta.resolve(DRACO);}catch{return DRACO_FALLBACK;}
}

// Resolves to {THREE, GLTFLoader, …, dracoPath}. A failed fetch is not remembered: asking again tries again.
export function loadThree(load=specifier=>import(specifier)){
  runtime??=Promise.all([load('three'),...Object.values(PARTS).map(specifier=>load(specifier))]).then(([THREE,...modules])=>{
    const parts=Object.fromEntries(Object.keys(PARTS).map((name,index)=>[name,modules[index][name]]));
    const missing=Object.keys(parts).filter(name=>!parts[name]);
    if(missing.length)throw new Error(`렌더 엔진 구성 누락: ${missing.join(', ')}`);
    return {THREE,...parts,dracoPath:dracoPath()};
  }).catch(error=>{runtime=null;throw error;});
  return runtime;
}

// The film encoder's container writer, asked for only when a film is saved.
export function loadMuxer(load=specifier=>import(specifier)){return load('mp4-muxer');}
