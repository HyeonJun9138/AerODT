// Shapes built round their own middle, handed to the graphics card as they are.
//
// The map has a flat mode. The engine therefore prepares every shape it combines for that mode too: it cuts it at the
// date line, so that no triangle is stretched over the whole flat map (GeometryPipeline.splitLongitude), and works out
// where each corner lies on the flat map (projectTo2D). Both read the shape's own coordinates. A building is built in
// metres round its own middle and put in its place by the primitive's model matrix, so to them it stands at the centre
// of the Earth, across the date line: every triangle was taken apart and copied corner by corner into a west and an
// east half, drawn as two shapes, and every corner was given a longitude and a latitude it does not have. For one
// vertiport that was 75 to 143 ms of a single frame on an office computer, and nothing of it could be seen: a model
// matrix counts in the round view only, so in the flat one such a shape never had a place.
//
// A shape that comes no further out from the centre of the Earth than this, its own size counted, is in coordinates of
// its own. It is not cut, and on the flat map all its corners fall on one point: nothing is drawn of it there.
export const LOCAL_REACH_M = 1e6;

export function isLocal(sphere) {
  const centre = sphere?.center;
  return Boolean(centre) && Math.hypot(centre.x, centre.y, centre.z) + sphere.radius < LOCAL_REACH_M;
}

// Goes through the engine's own exported object, which its combining step reads too (Cesium 1.143). Shapes combined in
// the engine's workers have a copy of it and are left as they were: they cost the drawing thread nothing.
export function keepLocalGeometryWhole(C) {
  const pipeline = C?.GeometryPipeline, split = pipeline?.splitLongitude, project = pipeline?.projectTo2D;
  if (typeof split !== 'function' || typeof project !== 'function') return false;
  if (split.aerodtLocal) return true;
  pipeline.splitLongitude = instance => isLocal(instance?.geometry?.boundingSphere) ? instance : split.call(pipeline, instance);
  pipeline.splitLongitude.aerodtLocal = true;
  pipeline.projectTo2D = (geometry, name, name3D, name2D, projection) => {
    if (!isLocal(geometry?.boundingSphere)) return project.call(pipeline, geometry, name, name3D, name2D, projection);
    const attribute = geometry.attributes[name];
    delete geometry.attributes[name];
    geometry.attributes[name3D] = attribute;
    geometry.attributes[name2D] = new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3, values: new Float64Array(attribute.values.length)});
    return geometry;
  };
  return true;
}
