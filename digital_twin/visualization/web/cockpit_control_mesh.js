// Small opaque cabin geometry, batched by the part that moves together.
export function controlMesh(C,id){
 const colour=hex=>C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(hex));
 const make=(geometry,at,hex,rotation)=>new C.GeometryInstance({geometry,id,modelMatrix:C.Matrix4.fromRotationTranslation(rotation??C.Matrix3.IDENTITY,new C.Cartesian3(...at),new C.Matrix4()),attributes:{color:colour(hex)}});
 const format=C.PerInstanceColorAppearance.VERTEX_FORMAT;
 return {
  box:(size,at,hex)=>make(C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(...size),vertexFormat:format}),at,hex),
  cylinder:(bottom,top,length,at,hex,rotation)=>make(new C.CylinderGeometry({bottomRadius:bottom,topRadius:top,length,slices:24,vertexFormat:format}),at,hex,rotation??C.Matrix3.fromRotationX(Math.PI/2)),
  oval:(size,at,hex,rotation)=>make(new C.EllipsoidGeometry({radii:new C.Cartesian3(...size),stackPartitions:12,slicePartitions:20,vertexFormat:format}),at,hex,rotation),
  // A shallow head and dark slot on a mounting surface, in the existing batch.
  // Small hardware uses fewer slices than hand-contact surfaces.
  screw:(radius,at)=>[
   make(new C.CylinderGeometry({bottomRadius:radius,topRadius:radius*.86,length:radius*.35,slices:12,vertexFormat:format}),
    [at[0],at[1]+radius*.175,at[2]],'#9babb1',C.Matrix3.fromRotationX(-Math.PI/2)),
   make(C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(radius*1.25,radius*.08,radius*.22),vertexFormat:format}),
    [at[0],at[1]+radius*.39,at[2]],'#263038')
  ],
  primitive:(parts,pick=true)=>new C.Primitive({geometryInstances:parts,appearance:new C.PerInstanceColorAppearance({closed:true,translucent:false}),modelMatrix:C.Matrix4.clone(C.Matrix4.IDENTITY,new C.Matrix4()),asynchronous:false,allowPicking:pick})
 };
}
