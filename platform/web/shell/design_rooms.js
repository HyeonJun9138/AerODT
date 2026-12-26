// Which page holds a step of 설계 or a row of 연구실. The app (app.js) and a page opened by its address alone
// (solutions/aam/aircraft_analysis/ui/entry.js) ask here, so both open the same thing.
//
// 설계 is one page in four steps, shown by its openStep(step,{aircraft}). The rows of 연구실 are tabs of the analysis room.
const TABS=Object.freeze({tunnel:'tunnel',thrust:'thrust'});
const HELD=Object.freeze(['shape','model','control','check']);
const PATIENCE_MS=12000;

export const holdsItself=step=>HELD.includes(step);
export function roomFor(item,Designer=null){
  if(item?.opens==='flight_design'&&(Designer?.steps??HELD).includes(item.id))return {item,step:item.id};
  return {item:item?.opens==='flight_lab'?item:{...item,opens:'flight_lab'},tab:TABS[item?.id]??null};
}
// Turns the opened page to the step or the tab. The analysis room takes a press only when it is not calculating.
export async function showRoom(studio,{step,tab,aircraft}={},{wait=ms=>new Promise(done=>setTimeout(done,ms))}={}){
  if(!studio)return false;
  if(step){await studio.openStep?.(step,{aircraft});return true;}
  if(!tab||studio.tab===tab)return true;
  for(let spent=0;studio.busy&&studio.alive!==false&&spent<PATIENCE_MS;spent+=60)await wait(60);
  if(studio.busy||studio.alive===false)return false;
  await studio.act?.('tab:'+tab);
  return true;
}
