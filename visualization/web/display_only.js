// Something on the map that is only looked at. `allowPicking: false` does not take it out of a pick: the engine (Cesium
// 1.143) goes on drawing it into the picking picture, with its depth and without an id, over whatever could be picked
// under it. Left out of those passes altogether, what lies under it answers.
export function displayOnly(primitive) {
  const draw = primitive?.update;
  if (typeof draw === 'function') primitive.update = function (frameState) {
    if (!frameState?.passes?.pick) return draw.call(this, frameState);
  };
  return primitive;
}
