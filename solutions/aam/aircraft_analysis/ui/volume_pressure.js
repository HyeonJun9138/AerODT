import * as T from 'three';
import {gridShader,pressureTints} from './volume_projection.js';
import {cellIndex} from './volume_grid.js';

// Every cell a triangle touches is solid, so the nearest fluid lies a
// little more than one cell off the drawn skin.
const reach=1.35;
// Below this share of fluid among the eight cells around the sample,
// look one cell farther out. Twice at most.
const thin=.02;
// Trust the normal of the model where it is within about 55 degrees of
// the triangle itself, and the triangle where they are 75 or more apart.
const agree=[.25,.6];

const vec=c=>'vec3('+c.join(',')+')';

// Sample the fluid just off the solid, in body coordinates. The surface
// field holds a pressure and a mark in every fluid cell and zeros inside
// the body. Dividing the two after interpolation leaves the solid out,
// or a pale seam appears wherever two parts of the airframe meet.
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
      uniform sampler2D surface;
      uniform float rangePa;
      void main(){
        // Some panels of a model are wound inside out and a few carry
        // normals that lie along the skin. Sample on the side of the
        // triangle that faces the viewer.
        vec3 face=cross(dFdx(gridPoint),dFdy(gridPoint));
        float area=length(face);
        vec3 n=normalize(outward);
        if(area>0.){
          face/=area;
          float c=dot(n,face);
          if(c<0.){n=-n;c=-c;}
          n=normalize(mix(face,n,smoothstep(${agree[0]},${agree[1]},c)));
        }
        vec3 p=gridPoint+${reach}*n;
        vec2 s=volume(surface,p).xy;
        for(int i=0;i<2&&s.y<${thin};i++)s=volume(surface,p+=n).xy;
        float pa=s.y<${thin}?0.:s.x/s.y;
        vec3 signColor=pa<0.?${vec(pressureTints.low)}:${vec(pressureTints.high)};
        vec3 colour=mix(${vec(pressureTints.none)},signColor,sqrt(clamp(abs(pa)/rangePa,0.,1.)));
        gl_FragColor=vec4(pow(colour*(.94+.06*n.y),vec3(2.2)),1.);
        #include <colorspace_fragment>
      }`});
}

// Only taps initiated by the user read individual voxels back to JS.
// The value is the one the fragment shader paints at that point.
export async function probeVolume(solver,surface,camera,x,y){
  const bounds=surface.canvas.getBoundingClientRect();
  const point={x:x-bounds.left,y:y-bounds.top};
  const ray=new T.Raycaster();
  ray.setFromCamera({x:point.x*2/bounds.width-1,y:1-point.y*2/bounds.height},camera);
  const hit=ray.intersectObject(surface.root,true).find(h=>h.object.visible);
  if(!hit||hit.object.material!==surface.material)return null;
  const {grid:g,u,renderer}=solver;
  const toWorld=new T.Matrix3().getNormalMatrix(hit.object.matrixWorld);
  const face=hit.face.normal.clone().applyNormalMatrix(toWorld);
  if(face.dot(ray.ray.direction)>0)face.negate();
  const n=(hit.normal??hit.face.normal).clone().applyNormalMatrix(toWorld);
  let c=n.dot(face);
  if(c<0){n.negate();c=-c;}
  n.lerpVectors(face,n,T.MathUtils.smoothstep(c,...agree)).normalize().applyMatrix3(u.bodyRotation.value);
  const p=hit.point.clone().applyMatrix3(u.bodyRotation.value).multiplyScalar(g.n)
    .add(new T.Vector3(...g.origin)).addScalar(-.5).addScaledVector(n,reach);
  const top=new T.Vector3(g.nx-1,g.ny-1,g.nz-1);
  for(let pass=0;pass<3;pass++){
    if(pass)p.add(n);
    // The same eight cells and weights as the filtered lookup of the shader.
    const q=p.clone().clamp(new T.Vector3(),top),a=q.clone().floor().min(top.clone().subScalar(1)),t=q.sub(a);
    const layers=await Promise.all([0,1].map(k=>{
      const i=cellIndex(g,a.x,a.y,a.z+k);
      return renderer.readRenderTargetPixelsAsync(solver.surface,i%g.width,Math.floor(i/g.width),2,2,new Uint16Array(16));
    }));
    let sum=0,share=0;
    for(let i=0;i<8;i++){
      const weight=(i&1?t.x:1-t.x)*(i&2?t.y:1-t.y)*(i&4?t.z:1-t.z),at=4*(i&3);
      sum+=weight*T.DataUtils.fromHalfFloat(layers[i>>2][at]);
      share+=weight*T.DataUtils.fromHalfFloat(layers[i>>2][at+1]);
    }
    if(share>=thin)return {...point,volumePa:sum/share};
  }
  return null;
}
