// The display's own grade: how many pixels the map is drawn with on this screen. It follows the 화질 choice
// (scene_look.js QUALITY_GRADES) and is measured by the map itself; nothing of it is chosen or shown on its own
// (2026-12-17: 화면 최적화 was a second quality choice beside 화질, with a readout and a 다시 맞추기 button under it).
// What a browser kept under the old row's key is not read.
export function displayQualitySetting({document,applyLabels=()=>{}}={}) {
  let mode='auto',resolution;
  // The size of the text only. A custom property that changes on <html> restyles every element of the page, 13 ms on
  // a desktop and 45 ms on a slowed phone, so nothing that follows the map's own grade is written there: that grade
  // changes in the middle of a turn.
  const update=profile=>{
    document?.documentElement.style.setProperty('--display-text-scale',String(profile.textScale));
    applyLabels(profile.labelPercent);
  };
  const calibrate=async options=>resolution?.calibrate(options);
  return {calibrate,get mode(){return mode;},
    // auto, sharp or efficient. Going back to auto measures the display again: what 다시 맞추기 was for.
    setMode(next){
      next=['sharp','efficient'].includes(next)?next:'auto';
      if(next===mode)return;
      mode=next;
      if(!resolution)return;
      resolution.setMode(mode);
      if(mode==='auto')void calibrate();
    },
    attach(value){resolution=value;resolution.onChange=update;resolution.setMode(mode);}};
}
