import {PROJECTIONS} from './aircraft_projections.js';

// The names the program says for the aircraft that the meshes name otherwise.
const NAMES={projectairsim_airtaxi:'에어택시'};
export const AIRCRAFT_VISUALS=PROJECTIONS.map(spec=>Object.freeze({...spec,name:NAMES[spec.id]??spec.name,
  plan:new URL('./'+spec.prefix+'_plan.png',import.meta.url).href,
  views:new URL('./'+spec.prefix+'_views.png',import.meta.url).href,
  assetRoot:'/visual-assets/aircraft/civilian/'+spec.id+'/',
}));
const largestSpan=Math.max(...AIRCRAFT_VISUALS.map(spec=>spec.displaySpan));

// The design's D sets the envelope of the largest aircraft. Preserve the
// relative sizes of the three airframes, including on resized legacy designs.
export const aircraftScale=(spec,d)=>d*spec.displaySpan/(largestSpan*spec.span);

export function aircraftVisualFor(id){
  const key=String(id??''),suffix=key.match(/\d+$/);
  let index=0;
  if(suffix){
    for(const digit of suffix[0])index=(index*10+Number(digit))%AIRCRAFT_VISUALS.length;
    index=(index+AIRCRAFT_VISUALS.length-1)%AIRCRAFT_VISUALS.length;
  }else{
    for(const letter of key)index=(Math.imul(index,31)+letter.charCodeAt(0))>>>0;
  }
  return AIRCRAFT_VISUALS[index%AIRCRAFT_VISUALS.length];
}
