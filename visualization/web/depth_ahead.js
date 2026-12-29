// A program that writes its own depth, as the engine's logarithm makes every program do, runs for each wall behind a wall:
// the card cannot know beforehand which of them wins, and a city is mostly walls behind walls. Here the corners name a
// depth no pixel of their surface comes under, and the program promises to write none below it. The card then leaves out
// what is hidden before it is painted (photo city over Mokdong on built-in graphics: a fifth less at half the picture's
// width, 2026-12-30). A browser without the switch draws as before.
export const canPromiseDepth=context=>Boolean(context?._gl?.getExtension?.('EXT_conservative_depth'));

// Before everything else in a fragment program.
export const DEPTH_PROMISE=`#extension GL_EXT_conservative_depth : require
layout(depth_greater) out highp float gl_FragDepth;
`;
// The depth of a corner, less what the logarithm bends between two of them `span` metres apart (GLSL). A surface that is
// long against its distance says nothing, that is the near plane.
export const cornerDepth=span=>`
  float far_=max(.01,gl_Position.w-czm_currentFrustum.x+1.),span=${span},rest=gl_Position.w-span;
  float least=rest>0.?log2(far_)*czm_oneOverLog2FarDepthFromNearPlusOne-.19*span*span/(rest*rest)*czm_oneOverLog2FarDepthFromNearPlusOne:-1.;
  gl_Position.z=clamp(2.*least-1.,-1.,1.)*gl_Position.w;
`;
// The same depth the engine writes.
export const PIXEL_DEPTH=`
#ifdef LOG_DEPTH
  gl_FragDepth=log2(1./gl_FragCoord.w-czm_currentFrustum.x+1.)*czm_oneOverLog2FarDepthFromNearPlusOne;
#else
  gl_FragDepth=gl_FragCoord.z;
#endif
`;

// For the programs the engine builds of a tile (its ShaderBuilder). It ends the vertex program with a depth of its own
// making; under that name it finds the one of the corners. LOG_DEPTH_WRITE keeps it from adding one to the fragments,
// which take PIXEL_DEPTH where DEPTH_AHEAD is set. No single surface in the photo city is as wide as this.
const TILE_SPAN_M='400.';
export function promiseTileDepth(builder,context){
  if(!canPromiseDepth(context))return;
  builder.addDefine('DEPTH_AHEAD');builder.addDefine('LOG_DEPTH_WRITE');
  builder.addVertexLines([`void aerodtCornerDepth(){${cornerDepth(TILE_SPAN_M)}}`,'#define czm_vertexLogDepth aerodtCornerDepth']);
  builder.addFragmentLines([DEPTH_PROMISE]);
}
