// What every piece of the ground is given alike is worked out and sent once a picture, not once a piece.
//
// A piece of ground is drawn with 78 values. A dozen are its own (where it lies, the photographs it wears), the rest are
// the same for all of them: the ground's material, its light, the camera. A wide screen in the finest quality draws 140
// pieces, so some nine thousand values a picture were asked for, compared with what the piece before had been given and
// dropped again. On a slower processor that was 3 to 4 % of a picture (2026-12-30, following an aircraft on its stand).
//
// A program keeps what it was given until it is given something else, and only pieces of ground are drawn with theirs.
// So the shared values go over with the first piece after anything they can depend on has moved on: another picture,
// camera, slice of the depth range or pass (the UniformState calls below). Pictures (samplers) are bound for every piece
// as before, because other programs bind theirs in between, and the drawing area can be set without any of those calls.
//
// Display only. The names are those of Cesium 1.143 (GlobeSurfaceTileProvider.createTileUniformMap); another version is
// left alone. Revalidate against the Cesium source when upgrading.
const MOVES_ON=['update','updateCamera','updateFrustum','updatePass'];
// The engine's own that hold for the whole globe. The material's (globe.material) are asked of the globe itself.
export const GLOBE_WIDE=new Set(['u_lightingFadeDistance','u_nightFadeDistance','u_zoomedOutOceanSpecularIntensity',
  'u_atmosphereLightIntensity','u_atmosphereRayleighCoefficient','u_atmosphereMieCoefficient','u_atmosphereRayleighScaleHeight',
  'u_atmosphereMieScaleHeight','u_atmosphereMieAnisotropy','u_minimumBrightness','u_hsbShift','u_frontFaceAlphaByDistance',
  'u_backFaceAlphaByDistance','u_undergroundColor','u_undergroundColorAlphaByDistance','u_lambertDiffuseMultiplier',
  'u_vertexShadowDarkness']);
const isPicture=uniform=>typeof uniform._setSampler==='function';
const perPiece=uniform=>isPicture(uniform)||/^czm_viewport/.test(uniform.name);

export function shareGroundValues(C,scene) {
  const program=C?.ShaderProgram?.prototype,state=C?.UniformState?.prototype,gl=scene?.context?._gl;
  if(!C?.VERSION?.startsWith?.('1.143')||!gl||!scene.globe||typeof program?._setUniforms!=='function'||
    MOVES_ON.some(name=>typeof state?.[name]!=='function'))return null;
  const handle=program.aerodtGroundValues??install(program,state);
  handle.globes.set(gl,scene.globe);
  return handle;
}

function install(program,state) {
  const globes=new WeakMap(),stats={pieces:0,spared:0};
  const send=program._setUniforms,kept={};
  for(const name of MOVES_ON){
    const step=kept[name]=state[name];
    state[name]=function(...args){this.aerodtStep=(this.aerodtStep??0)+1;return step.apply(this,args);};
  }
  // Which of a program's values are whose: read once a program, and again when the globe wears another material.
  const sort=(of,material)=>{
    const shared=[],own=[],both=new Set();
    for(const uniform of of._manualUniforms){
      if(!isPicture(uniform)&&(GLOBE_WIDE.has(uniform.name)||Object.hasOwn(material,uniform.name))){shared.push(uniform);both.add(uniform);}
      else own.push(uniform);
    }
    const engine=[],each=[];
    for(const entry of of._automaticUniforms){
      if(perPiece(entry.uniform))each.push(entry);else{engine.push(entry);both.add(entry.uniform);}
    }
    return {uniforms:of._uniforms,material,shared,own,engine,each,rest:of._uniforms.filter(uniform=>!both.has(uniform)),
      state:null,step:-1};
  };
  program._setUniforms=function(map,values,validate){
    if(validate||map===undefined||map===null||map.u_center3D===undefined||map.properties===undefined)return send.call(this,map,values,validate);
    const material=globes.get(this._gl)?._surface?._tileProvider?.materialUniformMap;
    if(!material)return send.call(this,map,values,validate);
    let plan=this.aerodtGroundPlan;
    if(plan===undefined||plan.uniforms!==this._uniforms||plan.material!==material)plan=this.aerodtGroundPlan=sort(this,material);
    const {own,each,rest,shared,engine}=plan;
    for(let i=0;i<own.length;i++)own[i].value=map[own[i].name]();
    for(let i=0;i<each.length;i++)each[i].uniform.value=each[i].automaticUniform.getValue(values);
    if(plan.state!==values||plan.step!==values.aerodtStep){
      plan.state=values;plan.step=values.aerodtStep;
      for(let i=0;i<shared.length;i++){const uniform=shared[i];uniform.value=map[uniform.name]();uniform.set();}
      for(let i=0;i<engine.length;i++){const {uniform,automaticUniform}=engine[i];uniform.value=automaticUniform.getValue(values);uniform.set();}
    }else stats.spared+=shared.length+engine.length;
    for(let i=0;i<rest.length;i++)rest[i].set();
    stats.pieces++;
  };
  const handle={globes,stats:()=>({...stats}),
    release(){
      program._setUniforms=send;Object.assign(state,kept);
      delete program.aerodtGroundValues;
    }};
  Object.defineProperty(program,'aerodtGroundValues',{value:handle,configurable:true});
  return handle;
}
