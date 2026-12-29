// What the weather of a film leaves on its ground (film_weather.js): the wet of its rain and the snow of its snowfall, on the
// photographs, on the roofs of the city and on the deck of a vertiport, in the shares the operations map has them
// (weather_surface_shader.js): a flurry is a dust in patches, a heavy fall takes what traffic and brooms keep bare.
export const COVER_GLSL=`
uniform vec4 lie;        // wet, snow, heavy snow, water that stands
uniform vec3 lieLight;   // how bright white is at this hour
float lieHash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float lieNoise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(lieHash(i),lieHash(i+vec2(1,0)),f.x),mix(lieHash(i+vec2(0,1)),lieHash(i+1.),f.x),f.y);
}
// at: metres; up: how much of a surface faces the sky; keeps: the share of the snow that stays on it.
// film: how much of a mirror its water makes of it; cover: how much of it is white.
vec3 lieOn(vec3 colour,vec2 at,float up,float keeps,out float film,out float cover){
  float patches=.45*lieNoise(at*.07+3.)+.30*lieNoise(at*.43)+.25*lieNoise(at*3.1);
  film=lie.x*up*(.40+.60*smoothstep(.38,.66,patches+.22*lie.w));
  cover=up*keeps*smoothstep(0.,.6,lie.y*1.6-1.+1.1*patches)*min(1.,lie.y*8.);
  // Water in the pores takes the light: stone and asphalt go dark, darkest where it stands.
  colour*=1.-lie.x*mix(.12,.40,up)*(.80+.3*patches)-.26*film*(1.-.35*lie.w*patches);
  return mix(colour,vec3(.67,.715,.77)*(.88+.22*patches)*lieLight,cover);
}
// What a photograph shows of a place, read from its colours: open water carries no snow, a road little.
float lieKeeps(vec3 colour){
  vec3 seen=sqrt(max(colour,vec3(0.)));
  float luma=dot(seen,vec3(.21,.72,.07)),high=max(seen.r,max(seen.g,seen.b)),low=min(seen.r,min(seen.g,seen.b));
  float green=(seen.g-max(seen.r,seen.b))/(luma+.06);
  float pool=smoothstep(-.05,.09,(min(seen.g,seen.b)-seen.r)/(luma+.06))*(1.-smoothstep(.085,.155,green))*(1.-smoothstep(.29,.36,luma));
  float road=(1.-smoothstep(.10,.24,(high-low)/(luma+.06)))*(1.-smoothstep(.46,.60,luma));
  return (1.-.92*pool)*(1.-road*mix(.60,.18,lie.z));
}
`;
// The finishes of a deck, its house and what stands on it. One pair of uniforms for all of them, written by its owner.
export function coverMaterial(material,{lie,lieLight}){
  if(!material?.isMeshStandardMaterial||Object.hasOwn(material,'onBeforeCompile'))return;
  material.onBeforeCompile=shader=>{
    shader.uniforms.lie=lie;shader.uniforms.lieLight=lieLight;
    shader.vertexShader='varying vec2 lieAt; varying float lieUp;\n'+shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\nlieAt=position.xz*vec2(length(modelMatrix[0].xyz),length(modelMatrix[2].xyz));lieUp=normalize(mat3(modelMatrix)*objectNormal).y;');
    shader.fragmentShader='varying vec2 lieAt; varying float lieUp;\n'+COVER_GLSL+shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
      #include <roughnessmap_fragment>
      if(lie.x+lie.y>0.){
        float film,cover,own=dot(sqrt(max(diffuseColor.rgb,vec3(0.))),vec3(.21,.72,.07));
        // The dark lanes are swept.
        float lane=1.-smoothstep(.26,.40,own);
        diffuseColor.rgb=lieOn(diffuseColor.rgb,lieAt,smoothstep(.45,.9,lieUp),1.-lane*mix(.72,.34,lie.z),film,cover);
        roughnessFactor=mix(mix(roughnessFactor,.17,.85*film),.96,cover);
      }`);
  };
}
