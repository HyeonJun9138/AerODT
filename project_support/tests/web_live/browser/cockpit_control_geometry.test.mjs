import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitStick} from '../../../../digital_twin/visualization/web/cockpit_stick.js';
import {CockpitThrottle} from '../../../../digital_twin/visualization/web/cockpit_throttle.js';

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

test('stick grip has a broad curved palm rest below its curved hand contact surface',()=>{
  const {control}=fixture(CockpitStick),w=.4,h=.33;
  const curves=control.lever.geometryInstances.filter(p=>p.geometry.kind==='oval');
  const palm=curves.find(p=>at(p).y>h*.17&&at(p).y<h*.25&&p.geometry.radii.x>=w*.095);
  assert.ok(palm,'palm shelf must project beyond the grip, not just add finger rings');
  assert.ok(palm.geometry.radii.y<h*.035,'shelf is shallow, not another spherical knob');
  assert.ok(curves.some(p=>at(p).y>h*.27&&p.geometry.radii.y>h*.08));
  // An inert coloured button implies a function that the pointer cannot offer.
  for(const p of control.lever.geometryInstances){
    const rgb=p.attributes.color.css.slice(1).match(/../g).map(v=>parseInt(v,16));
    assert.ok(Math.max(...rgb)-Math.min(...rgb)<65,'grip details are neutral mechanical parts, not dummy switches');
  }
});

test('throttle has curved guide shoulders and a transverse metal pivot under the curved handle',()=>{
  const {control}=fixture(CockpitThrottle),w=.4,h=.33;
  const curves=control.base.geometryInstances.filter(p=>p.geometry.kind==='oval'&&Math.abs(at(p).x)>w*.1);
  assert.ok(curves.some(p=>at(p).x<0&&p.geometry.radii.z>h*.17),'left curved guide');
  assert.ok(curves.some(p=>at(p).x>0&&p.geometry.radii.z>h*.17),'right curved guide');
  const pivot=control.lever.geometryInstances.find(p=>p.geometry.kind==='cylinder'&&
    p.modelMatrix.rotation?.axis==='y'&&Math.abs(p.modelMatrix.rotation.angle)===Math.PI/2);
  assert.ok(pivot,'hinge cylinder axis must run across the quadrant rather than vertically');
  assert.ok(control.lever.geometryInstances.some(p=>p.geometry.kind==='oval'&&
    at(p).y>h*.27&&p.geometry.radii.x>w*.09));
});

for(const Type of [CockpitStick,CockpitThrottle]){
  test(`${Type.name}: four slotted mechanical fasteners and contrasting rubber/metal`,()=>{
    const {control}=fixture(Type),w=.4,h=.33;
    const parts=control.base.geometryInstances;
    const fasteners=parts.filter(p=>p.geometry.kind==='cylinder'&&p.geometry.bottomRadius<w*.015&&
      Math.abs(at(p).x)>w*.1&&Math.abs(at(p).z)>h*.1);
    assert.equal(fasteners.length,4,'four corner fasteners, no individual draw calls');
    for(const screw of fasteners){
      assert.ok(parts.some(p=>p.geometry.kind==='box'&&Math.abs(at(p).x-at(screw).x)<1e-10&&
        Math.abs(at(p).z-at(screw).z)<1e-10&&at(p).y>at(screw).y),'visible screw slot');
    }
    const colours=[...parts,...control.lever.geometryInstances].map(p=>
      (p.attributes.color.css??p.attributes.color).slice(1).match(/../g).reduce((s,v)=>s+parseInt(v,16),0)/3);
    assert.ok(Math.min(...colours)<35&&Math.max(...colours)>140,'rubber and machined metal retain contrast');
  });

  test(`${Type.name}: bounded geometry, opaque two-batch picking and zero geometry churn`,t=>{
    const {control,counts,options,list}=fixture(Type);
    const parts=list.flatMap(p=>p.geometryInstances);
    assert.equal(list.length,2);
    assert.ok(parts.length<=80,`${parts.length} instances exceed the per-control build budget`);
    // Conservative triangle upper bound from Cesium tessellation options.
    let triangles=0;
    for(const p of parts){
      const g=p.geometry;
      assert.equal(g.vertexFormat,'pic');
      assert.ok(Object.values(at(p)).every(Number.isFinite));
      if(g.kind==='box'){
        assert.ok(Object.values(g.dimensions).every(v=>Number.isFinite(v)&&v>0));triangles+=12;
      }else if(g.kind==='cylinder'){
        assert.ok([g.bottomRadius,g.topRadius,g.length].every(v=>Number.isFinite(v)&&v>0));
        assert.ok(g.slices>=12&&g.slices<=24);triangles+=4*g.slices;
      }else{
        assert.ok(Object.values(g.radii).every(v=>Number.isFinite(v)&&v>0));
        assert.ok(g.stackPartitions>=8&&g.slicePartitions>=12);
        triangles+=2*(g.stackPartitions+1)*(g.slicePartitions+1);
      }
    }
    assert.ok(triangles<=6500,`${triangles} triangle upper bound exceeds 6500`);
    t.diagnostic(`${parts.length} instances; ${triangles} triangle upper bound; 2 opaque primitives`);
    for(const p of list){
      assert.equal(p.appearance.closed,true);assert.equal(p.appearance.translucent,false);
      assert.equal(p.asynchronous,false);
    }
    assert.equal(control.base.allowPicking,false);assert.equal(control.lever.allowPicking,true);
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
    control.update(options);assert.equal(list.length,2);assert.ok(list.every(p=>!old.includes(p)));
    assert.equal(counts.primitives,4);
    control.destroy();control.destroy();assert.equal(list.length,0);assert.equal(control.drag,null);assert.equal(control.scene,null);
  });
}

test('throttle readout remains in the stationary batch and updates existing segment attributes',()=>{
  const {control,options,counts}=fixture(CockpitThrottle);
  const segments=control.base.geometryInstances.filter(p=>p.id.includes('-readout-'));
  assert.equal(segments.length,21);
  const before={...counts};
  for(const value of [0,.37,1,NaN]){
    control.update({...options,throttle:value});
    assert.equal(control.readoutText,Number.isNaN(value)?'---':String(Math.round(value*100)).padStart(3,' '));
  }
  assert.deepEqual(counts,before);
  assert.deepEqual(segments.filter(p=>p.attributes.color==='#71e0c4').map(p=>p.id),
    [0,1,2].map(i=>`cockpit-throttle-readout-${i}-g`));
});
