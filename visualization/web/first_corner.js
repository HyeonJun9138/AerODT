// Which corner of a triangle speaks for the whole of it.
//
// A value that is the same all over a triangle (`flat` in a shader) is taken from the triangle's last corner in WebGL
// and from its first in Direct3D. ANGLE makes up for the difference with a geometry shader in front of every program
// that has such a value. Every tile of the city has one, the number of the outline it is cut away inside
// (clip_regions_near.js), so its triangles all went through that extra stage, which built-in graphics are slow at.
// Told that the first corner will do, ANGLE leaves the stage out. The engine's flat values (that number, and for a
// name or a symbol which side of a split it belongs to and how deep the ellipsoid lies behind it) are the same at every
// corner or as good from one as from another, so the picture stays what it was.
// Where the browser has no such switch (WEBGL_provoking_vertex) nothing changes.
export function firstCornerSpeaks(scene){
  const gl=scene?.context?._gl,kit=gl?.getExtension?.('WEBGL_provoking_vertex');
  if(typeof kit?.provokingVertexWEBGL!=='function')return false;
  kit.provokingVertexWEBGL(kit.FIRST_VERTEX_CONVENTION_WEBGL);
  return true;
}
