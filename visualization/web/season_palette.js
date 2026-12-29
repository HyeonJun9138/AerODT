// What plants look like through the year round Seoul, in one place, so that the trees near the eye, the
// woods on the hills behind them and the lawns between never disagree. Colours are sRGB, 0..255, as a
// camera sees them from the air in full sun on a clear noon; shade and weather are put on afterwards.
export const SEASONS=Object.freeze(['spring','summer','autumn','winter']);
const c=Object.freeze;
export const SEASON_PALETTE=c({
  // broadleaf: from..to across the trees of one wood. pine: evergreens. lawn: mown grass. meadow: rough
  // grass of banks and fields. reed: river reeds and silver grass. litter: the floor under the trees.
  spring:c({broadleaf:c([[96,120,60],[134,146,82]]),pine:c([62,84,48]),lawn:c([128,142,78]),meadow:c([132,138,82]),reed:c([150,142,96]),litter:c([112,100,74])}),
  summer:c({broadleaf:c([[50,74,40],[82,100,52]]),pine:c([50,74,42]),lawn:c([98,116,60]),meadow:c([104,114,64]),reed:c([112,128,64]),litter:c([78,82,50])}),
  autumn:c({broadleaf:c([[150,86,40],[192,148,56]]),pine:c([60,80,46]),lawn:c([148,140,82]),meadow:c([156,136,82]),reed:c([188,164,116]),litter:c([134,100,62])}),
  winter:c({broadleaf:c([[98,92,85],[124,115,104]]),pine:c([58,72,48]),lawn:c([172,154,110]),meadow:c([156,136,100]),reed:c([178,152,106]),litter:c([122,104,82])}),
});
// How much of a broadleaved crown still carries leaves.
export const LEAF_SHARE=c({spring:.8,summer:1,autumn:.85,winter:0});
// Share of evergreens: planted parks and streets, apartment gardens, and the hills round the city.
export const EVERGREEN_SHARE=c({street:.06,park:.22,estate:.30,hill:.34});
