// The map seen whole: from this height on the network is looked at as a network and the land as a land. Below, a route
// is a corridor of its true width, a vertiport a building and an aircraft an aircraft. One answer for every layer that
// changes its dress between the two, so that they change together and slowly.
export const OVERVIEW_HEIGHTS=[2500,7000];
export function overviewShare(heightM){
  const [from,to]=OVERVIEW_HEIGHTS,t=Math.max(0,Math.min(1,((Number.isFinite(heightM)?heightM:0)-from)/(to-from)));
  return t*t*(3-2*t);
}
// What the opening has shown so far (globe.js): the lines run out from the vertiports, the vertiports light up, the
// names come last. 1 whenever nothing is being opened.
export function unveiled(scene,part){const share=scene?.aerodtUnveil?.[part];return Number.isFinite(share)?Math.max(0,Math.min(1,share)):1;}
