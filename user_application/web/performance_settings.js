// What the map's layers may draw and keep (performance_profile.js presets) follows the 화질 choice
// (scene_look.js QUALITY_GRADES). There was a preset to pick here as well, with eleven sliders under it and a line of
// frame figures (2026-12-17, the owner: "그래픽에서 이미 선택했는데 여기 프리셋이 또 있어?"); none of it is offered
// now, and what a browser kept under the old key is not read.
export function performanceSettings({profile}={}) {
  let preset='balanced',apply=()=>{};
  return {get preset(){return preset;},get value(){return profile({preset});},
    choose(next){
      if(next===preset)return;
      preset=next;apply(profile({preset}));
    },
    attach(next){apply=next;apply(profile({preset}));}};
}
