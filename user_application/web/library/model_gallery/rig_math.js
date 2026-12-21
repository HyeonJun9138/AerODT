// Cesium's small matrix vocabulary over plain column-major arrays (the layout of three's Matrix4.elements), and a
// three.js model's nodes handed out the way a Cesium model hands out its own. With these the operations map's rigs
// (gear_pose.js, control_surface_pose.js) drive a three.js model unchanged (airframe_motion.js).
class Vector{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}}
export const RIG_MATH={
  Cartesian3:Object.assign(Vector,{
    fromArray:a=>new Vector(a[0],a[1],a[2]),
    normalize:(v,r)=>{const n=Math.hypot(v.x,v.y,v.z)||1;r.x=v.x/n;r.y=v.y/n;r.z=v.z/n;return r;},
    add:(a,b,r)=>{r.x=a.x+b.x;r.y=a.y+b.y;r.z=a.z+b.z;return r;},
    multiplyByScalar:(a,s,r)=>{r.x=a.x*s;r.y=a.y*s;r.z=a.z*s;return r;}}),
  Quaternion:Object.assign(class{constructor(){this.axis=null;this.angle=0;}},{
    fromAxisAngle:(axis,angle,r)=>{r.axis={x:axis.x,y:axis.y,z:axis.z};r.angle=angle;return r;}}),
  Matrix3:Object.assign(class extends Array{constructor(){super(9).fill(0);}},{
    fromQuaternion:(q,r)=>{const {x,y,z}=q.axis,c=Math.cos(q.angle),s=Math.sin(q.angle),t=1-c;
      const m=[t*x*x+c,t*x*y+s*z,t*x*z-s*y, t*x*y-s*z,t*y*y+c,t*y*z+s*x, t*x*z+s*y,t*y*z-s*x,t*z*z+c];
      for(let i=0;i<9;i++)r[i]=m[i];return r;},
    multiply:(a,b,r)=>{const o=[];for(let c=0;c<3;c++)for(let row=0;row<3;row++){let s=0;for(let k=0;k<3;k++)s+=a[k*3+row]*b[c*3+k];o[c*3+row]=s;}
      for(let i=0;i<9;i++)r[i]=o[i];return r;},
    multiplyByScalar:(a,s,r)=>{for(let i=0;i<9;i++)r[i]=a[i]*s;return r;}}),
  Matrix4:Object.assign(class extends Array{constructor(){super(16).fill(0);}},{
    clone:(m,r)=>{for(let i=0;i<16;i++)r[i]=m[i];return r;},
    getTranslation:(m,r)=>{r.x=m[12];r.y=m[13];r.z=m[14];return r;},
    getMatrix3:(m,r)=>{for(let c=0;c<3;c++)for(let row=0;row<3;row++)r[c*3+row]=m[c*4+row];return r;},
    fromRotationTranslation:(m3,t,r)=>{for(let c=0;c<3;c++){for(let row=0;row<3;row++)r[c*4+row]=m3[c*3+row];r[c*4+3]=0;}
      r[12]=t.x;r[13]=t.y;r[14]=t.z;r[15]=1;return r;}}),
};

// A three.js model's nodes as the rigs want them: `originalMatrix` as authored, and a `matrix` that writes through.
export function rigModel(root){
  const nodes=new Map();
  return {getNode(name){
    if(nodes.has(name))return nodes.get(name);
    const object=root.getObjectByName(name);
    let node=null;
    if(object){
      object.updateMatrix();
      const rest=Array.from(object.matrix.elements);
      node={originalMatrix:rest,held:rest,get matrix(){return this.held;},
        set matrix(m){this.held=m;object.matrix.fromArray(m);object.matrix.decompose(object.position,object.quaternion,object.scale);}};
    }
    nodes.set(name,node);return node;
  }};
}
