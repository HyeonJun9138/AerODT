import {INCEPTOR_PARTS} from './cockpit_inceptor_mesh.js';

// The modelled side-stick and thrust lever as Cesium geometry, batched by the part that
// moves together. Vertices are in metres with the origin at the control's own pivot;
// `metre` is how many cabin units one metre is in the aircraft that shows them.
const bytes=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
const unpacked=new Map();
export function inceptorPart(name){
 if(!unpacked.has(name)){
  const [vertices,faces]=INCEPTOR_PARTS[name].map(bytes),count=vertices.length/12,view=new DataView(vertices.buffer);
  const metres=new Float64Array(count*3),normals=new Float32Array(count*3),colours=new Uint8Array(count*4);
  for(let i=0;i<count;i++){
   for(let k=0;k<3;k++){
    metres[3*i+k]=view.getInt16(12*i+2*k,true)/10000;normals[3*i+k]=view.getInt8(12*i+6+k)/127;colours[4*i+k]=vertices[12*i+9+k];
   }
   colours[4*i+3]=255;
  }
  unpacked.set(name,{metres,normals,colours,indices:new Uint16Array(faces.buffer)});
 }
 return unpacked.get(name);
}
export function controlMesh(C,id,metre){
 const colour=hex=>C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(hex));
 const format=C.PerInstanceColorAppearance.VERTEX_FORMAT;
 return {
  part(name){
   const {metres,normals,colours,indices}=inceptorPart(name),values=metres.map(v=>v*metre);
   const attribute=(componentDatatype,componentsPerAttribute,values,normalize=false)=>new C.GeometryAttribute({componentDatatype,componentsPerAttribute,values,normalize});
   return new C.GeometryInstance({id,geometry:new C.Geometry({
    attributes:{position:attribute(C.ComponentDatatype.DOUBLE,3,values),normal:attribute(C.ComponentDatatype.FLOAT,3,normals),
     color:attribute(C.ComponentDatatype.UNSIGNED_BYTE,4,colours,true)},
    indices,primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(values)})});
  },
  box:(size,at,hex)=>new C.GeometryInstance({id,
   geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(...size.map(v=>v*metre)),vertexFormat:format}),
   modelMatrix:C.Matrix4.fromRotationTranslation(C.Matrix3.IDENTITY,new C.Cartesian3(...at.map(v=>v*metre)),new C.Matrix4()),
   attributes:{color:colour(hex)}}),
  primitive:(parts,pick=true)=>new C.Primitive({geometryInstances:parts,appearance:new C.PerInstanceColorAppearance({closed:true,translucent:false}),modelMatrix:C.Matrix4.clone(C.Matrix4.IDENTITY,new C.Matrix4()),asynchronous:false,allowPicking:pick})
 };
}
