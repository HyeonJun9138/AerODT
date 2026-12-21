// Dim only the chamber and the raised ground plane. Apply the tint after the
// display transform so bright strips, reflections and grilles recede together.
// Never change scene lights, the environment capture or the measured colours.
export function chamberLighting(room,board){
  const tint={value:Float32Array.of(1,1,1)};
  const materials=new Set();
  for(const root of [room,board])root.traverse(({material})=>{
    if(!material)return;
    if(Array.isArray(material))material.forEach(m=>materials.add(m));
    else materials.add(material);
  });
  for(const material of materials){
    material.onBeforeCompile=shader=>{
      shader.uniforms.chamberTint=tint;
      shader.fragmentShader='uniform vec3 chamberTint;\n'+shader.fragmentShader.replace(
        '#include <colorspace_fragment>',
        '#include <colorspace_fragment>\n gl_FragColor.rgb *= chamberTint;');
    };
  }

  // Advance on the existing render clock. Reversing mid-fade retraces the
  // same curve, and a stationary test stand stops drawing once it settles.
  let phase=0;
  return (active,dt,reducedMotion)=>{
    const target=active?1:0;
    if(phase===target)return false;
    const step=dt/.32;
    phase=reducedMotion?target:active?Math.min(1,phase+step):Math.max(0,phase-step);
    const f=phase*phase*(3-2*phase);
    tint.value[0]=1-.69*f;
    tint.value[1]=1-.64*f;
    tint.value[2]=1-.58*f;
    return true;
  };
}
