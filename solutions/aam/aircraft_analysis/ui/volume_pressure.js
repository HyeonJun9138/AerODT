import * as T from 'three';
import {gridShader} from './volume_projection.js';
import {cellIndex} from './volume_grid.js';

// Sample the fluid just off the solid, in body coordinates. Never assign
// the zeros stored inside the body to the visible pressure surface.
export function volumePressure(grid,uniforms){
  uniforms.bodyRotation={value:new T.Matrix3()};
  uniforms.rangePa={value:1};
  return new T.ShaderMaterial({uniforms,side:T.DoubleSide,toneMapped:false,
    vertexShader:gridShader(grid)+`
      uniform mat3 bodyRotation;
      varying vec3 gridPoint;
      varying vec3 outward;
      void main(){
        vec4 world=modelMatrix*vec4(position,1.);
        gridPoint=origin+resolution*(bodyRotation*world.xyz);
        outward=bodyRotation*transpose(mat3(viewMatrix))*normalMatrix*normal;
        gl_Position=projectionMatrix*viewMatrix*world;
      }`,
    fragmentShader:gridShader(grid)+`
      varying vec3 gridPoint;
      varying vec3 outward;
      uniform float rangePa;
      void main(){
        vec3 n=normalize(outward);
        vec3 p=gridPoint+1.35*n;
        if(solid(ivec3(p+.5)))p+=n;
        float pa=volume(velocity,p).w*pressureUnit;
        vec3 signColor=pa<0.?vec3(.025,.29,.84):vec3(.94,.19,.055);
        vec3 colour=mix(vec3(.92,.95,.96),signColor,sqrt(clamp(abs(pa)/rangePa,0.,1.)));
        gl_FragColor=vec4(pow(colour*(.94+.06*n.y),vec3(2.2)),1.);
        #include <colorspace_fragment>
      }`});
}

// Only taps initiated by the user read individual voxels back to JS.
// Interpolate the same eight neighbours as the trilinear fragment lookup.
export async function probeVolume(solver,surface,camera,x,y){
  const bounds=surface.canvas.getBoundingClientRect();
  const point={x:x-bounds.left,y:y-bounds.top};
  const ray=new T.Raycaster();
  ray.setFromCamera({x:point.x*2/bounds.width-1,y:1-point.y*2/bounds.height},camera);
  const hit=ray.intersectObject(surface.root,true).find(h=>h.object.visible);
  if(!hit||hit.object.material!==surface.material)return null;
  const {grid:g,u,renderer,state}=solver;
  const C=u.bodyRotation.value,unit=u.pressureUnit.value;
  const normal=(hit.normal??hit.face.normal).clone()
    .applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld)).applyMatrix3(C);
  const p=hit.point.clone().applyMatrix3(C).multiplyScalar(g.n).add(new T.Vector3(...g.origin))
    .addScalar(-.5).addScaledVector(normal,1.35);
  if(u.hull.value.image.data[cellIndex(g,Math.round(p.x),Math.round(p.y),Math.round(p.z))])p.add(normal);
  const a=p.clone().floor(),t=p.sub(a);
  const values=await Promise.all([0,1].map(async k=>{
    const i=cellIndex(g,a.x,a.y,a.z+k);
    const data=await renderer.readRenderTargetPixelsAsync(state,i%g.width,Math.floor(i/g.width),2,2,new Uint16Array(16));
    const read=j=>T.DataUtils.fromHalfFloat(data[4*j+3]);
    return (1-t.y)*((1-t.x)*read(0)+t.x*read(1))+t.y*((1-t.x)*read(2)+t.x*read(3));
  }));
  return {...point,volumePa:unit*((1-t.z)*values[0]+t.z*values[1])};
}
