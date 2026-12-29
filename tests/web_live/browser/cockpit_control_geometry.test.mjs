import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitStick} from '../../../visualization/web/cockpit_stick.js';
import {CockpitThrottle} from '../../../visualization/web/cockpit_throttle.js';
import {inceptorPart} from '../../../visualization/web/cockpit_control_mesh.js';

// Capture the geometry submitted to Cesium, without a browser/WebGL context.
// Keep the same small API surface as cockpit_throttle.test.mjs.
function fixture(Type) {
  const counts={geometry:0,instances:0,primitives:0},list=[];
  class Matrix4 {
    constructor(...values){this.values=values;}
    static IDENTITY=Object.freeze(new Matrix4());
    static clone(source,out){out.source=source;return out;}
    static fromRotationTranslation(rotation,translation,out=new Matrix4()){
      Object.assign(out,{rotation,translation});return out;
    }
    static multiply(a,b,out){out.product=[a,b];return out;}
  }
  class Matrix3 {
    static IDENTITY=Object.freeze(new Matrix3());
    static fromRotationX(angle){return {axis:'x',angle};}
    static fromRotationY(angle){return {axis:'y',angle};}
    static fromRotationZ(angle){return {axis:'z',angle};}
    static multiply(a,b,out){out.product=[a,b];return out;}
  }
  class Cartesian3 {
    constructor(x,y,z){Object.assign(this,{x,y,z});}
    static ZERO=Object.freeze(new Cartesian3(0,0,0));
  }
  const geometry=(kind,options)=>{counts.geometry++;return {kind,...options};};
  const C={Matrix4,Matrix3,Cartesian3,
    BoxGeometry:{fromDimensions:o=>geometry('box',o)},
    CylinderGeometry:class {constructor(o){return geometry('cylinder',o);}},
    EllipsoidGeometry:class {constructor(o){return geometry('oval',o);}},
    ComponentDatatype:{DOUBLE:5130,FLOAT:5126,UNSIGNED_BYTE:5121},PrimitiveType:{TRIANGLES:4},
    BoundingSphere:{fromVertices:v=>({count:v.length})},
    GeometryAttribute:class {constructor(o){Object.assign(this,o);}},
    Geometry:class {constructor(o){return geometry('mesh',o);}},
    Color:{fromCssColorString:css=>({css})},
    ColorGeometryInstanceAttribute:{fromColor:c=>c,toValue:c=>c.css},
    PerInstanceColorAppearance:Object.assign(class {constructor(o){Object.assign(this,o);}},{VERTEX_FORMAT:'pic'}),
    GeometryInstance:class {constructor(o){counts.instances++;Object.assign(this,o);}},
    Primitive:class {
      constructor(o){counts.primitives++;Object.assign(this,o);this.ready=true;}
      getGeometryInstanceAttributes(id){return this.geometryInstances.find(p=>p.id===id).attributes;}
    },
  };
  const scene={picked:null,pick(){return this.picked;},primitives:{
    add:p=>list.push(p),remove:p=>{const i=list.indexOf(p);if(i>=0)list.splice(i,1);},
  }};
  const profile={screens:[{id:'nav',center:[0,1.1,.9],right:[0,0,1],up:[0,1,0],width:.4,height:.33}]};
  const control=new Type(C,scene),options={matrix:new Matrix4(),scale:2,profile,throttle:.5,controls:{}};
  control.update(options);
  return {C,control,scene,list,counts,options};
}
const at=p=>p.modelMatrix.translation;
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);

const points=name=>{const m=inceptorPart(name).metres;return Array.from({length:m.length/3},(_,i)=>[...m.slice(3*i,3*i+3)]);};
const span=(list,k)=>Math.max(...list.map(p=>p[k]))-Math.min(...list.map(p=>p[k]));

test('the side-stick is a hand-sized grip that widens to a palm shelf at its foot',()=>{
  const grip=points('stick_grip'),upper=grip.filter(p=>p[1]>.07&&p[1]<.11),shelf=grip.filter(p=>p[1]>.03&&p[1]<.05);
  const top=Math.max(...grip.map(p=>p[1]));
  assert.ok(top>.11&&top<.16,`${top} m tall`);
  assert.ok(span(upper,2)>.03&&span(upper,2)<.075,'fingers close round it');
  assert.ok(span(shelf,2)>span(upper,2),'the hand rests on a shelf wider than the grip');
});

test('the thrust lever carries a palm-wide head on a quadrant that stands across its hinge',()=>{
  const head=points('throttle_grip').filter(p=>p[1]>.05),base=points('throttle_base');
  assert.ok(span(head,0)>.04||span(head,2)>.06,'a palm covers the head');
  assert.ok(Math.min(...base.map(p=>p[1]))<-.012&&Math.max(...base.map(p=>p[1]))>.02,'drum above the console, plate let into it');
});

for(const Type of [CockpitStick,CockpitThrottle]){
  test(`${Type.name}: outward faces, unit normals, dark rubber beside bright metal`,()=>{
    const names=Type===CockpitStick?['stick_base','stick_grip']:['throttle_base','throttle_grip'];let low=255,high=0;
    for(const name of names){
      const {metres,normals,colours,indices}=inceptorPart(name);let agree=0;
      for(let i=0;i<normals.length;i+=3)assert.ok(Math.abs(Math.hypot(normals[i],normals[i+1],normals[i+2])-1)<.03,name);
      const at=i=>metres.slice(3*i,3*i+3);
      for(let f=0;f<indices.length;f+=3){
        const [a,b,c]=[0,1,2].map(k=>at(indices[f+k])),u=b.map((v,k)=>v-a[k]),v=c.map((w,k)=>w-a[k]);
        const n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
        if([0,1,2].reduce((t,k)=>t+n[k]*[0,1,2].reduce((q,m)=>q+normals[3*indices[f+m]+k],0),0)>=0)agree++;
      }
      assert.ok(agree>indices.length/3*.98,`${name}: ${agree} of ${indices.length/3} faces look outward`);
      for(let i=0;i<colours.length;i+=4){const g=(colours[i]+colours[i+1]+colours[i+2])/3;low=Math.min(low,g);high=Math.max(high,g);}
    }
    assert.ok(low<45&&high>130,`${low} to ${high}`);
  });

  test(`${Type.name}: bounded geometry, opaque picking of the moving part alone and zero geometry churn`,t=>{
    const {control,counts,options,list}=fixture(Type);
    const parts=list.flatMap(p=>p.geometryInstances);
    const drawn=Type===CockpitStick?2:3;                 // the thrust lever's window is lit apart from its quadrant
    assert.equal(list.length,drawn);
    assert.ok(parts.length<=80,`${parts.length} instances exceed the per-control build budget`);
    let triangles=0;
    for(const p of parts){
      const g=p.geometry;
      if(g.kind==='box'){
        assert.equal(g.vertexFormat,'pic');assert.ok(Object.values(at(p)).every(Number.isFinite));
        assert.ok(Object.values(g.dimensions).every(v=>Number.isFinite(v)&&v>0));triangles+=12;
      }else{
        assert.equal(g.kind,'mesh');const count=g.attributes.position.values.length/3;
        assert.ok(g.attributes.position.values.every(Number.isFinite)&&g.indices.every(i=>i<count));
        assert.equal(g.attributes.color.values.length,count*4);assert.equal(g.attributes.normal.values.length,count*3);
        triangles+=g.indices.length/3;
      }
    }
    assert.ok(triangles<=3000,`${triangles} triangles exceed 3000`);
    t.diagnostic(`${parts.length} instances; ${triangles} triangles; ${drawn} opaque primitives`);
    for(const p of list){
      assert.equal(p.appearance.closed,true);assert.equal(p.appearance.translucent,false);
      assert.equal(p.asynchronous,false);
    }
    assert.equal(control.base.allowPicking,false);assert.equal(control.lever.allowPicking,true);
    if(control.readout)assert.equal(control.readout.allowPicking,false);
    assert.ok(control.lever.geometryInstances.every(p=>p.id===(Type===CockpitStick?'cockpit-stick':'cockpit-throttle')));
    const before={...counts},base=control.base,lever=control.lever;
    for(let i=0;i<240;i++)control.update({...options,throttle:i/239,controls:{pitch:Math.sin(i),roll:Math.cos(i),yaw:.2}});
    assert.deepEqual(counts,before,'updates must not construct geometry, instances or primitives');
    assert.equal(control.base,base);assert.equal(control.lever,lever);
    assert.equal(base.modelMatrix.product[0],options.matrix);
    assert.equal(lever.modelMatrix.product[0],options.matrix);
  });

  test(`${Type.name}: centre/left frame, input, hide, replacement and disposal remain unchanged`,()=>{
    const {control,scene,options,list,counts}=fixture(Type),isStick=Type===CockpitStick;
    [-.132,.704,isStick?.9:.46].forEach((v,i)=>close(control.frame.anchor[i],v));
    assert.deepEqual(control.frame.right,[0,0,1]);assert.deepEqual(control.frame.up,[0,1,0]);
    assert.deepEqual(control.frame.toward,[-1,0,0]);
    scene.picked={id:'not-a-control'};assert.equal(control.grab({x:20,y:30},isStick?{}:.5),false);
    scene.picked={id:isStick?'cockpit-stick':'cockpit-throttle'};
    assert.equal(control.grab({x:20,y:30},isStick?{roll:.2,pitch:-.3}:.5),true);
    const moved=control.move({x:31,y:11});
    if(isStick){close(moved.x,.3);close(moved.y,-.3-19/110);}else close(moved,.6);
    control.release();assert.equal(control.move({x:0,y:0}),null);
    control.update({...options,visible:false});assert.ok(list.every(p=>p.show===false));
    assert.equal(control.grab({x:20,y:30},isStick?{}:.5),false);
    const old=[...list];control.update(options);assert.deepEqual(list,old);
    control.update({...options,profile:{screens:[]}});assert.equal(list.length,0);
    control.update(options);assert.equal(list.length,isStick?2:3);assert.ok(list.every(p=>!old.includes(p)));
    assert.equal(counts.primitives,isStick?4:6);
    control.destroy();control.destroy();assert.equal(list.length,0);assert.equal(control.drag,null);assert.equal(control.scene,null);
  });
}

test('throttle readout stands still with the quadrant and updates existing segment attributes',()=>{
  const {control,options,counts}=fixture(CockpitThrottle);
  const segments=control.readout.geometryInstances.filter(p=>p.id.includes('-readout-'));
  assert.equal(segments.length,21);
  assert.equal(control.readout.modelMatrix.source,control.base.modelMatrix);
  const before={...counts};
  for(const value of [0,.37,1,NaN]){
    control.update({...options,throttle:value});
    assert.equal(control.readoutText,Number.isNaN(value)?'---':String(Math.round(value*100)).padStart(3,' '));
  }
  assert.deepEqual(counts,before);
  assert.deepEqual(segments.filter(p=>p.attributes.color==='#71e0c4').map(p=>p.id),
    [0,1,2].map(i=>`cockpit-throttle-readout-${i}-g`));
});
