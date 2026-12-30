// A short-lived, same-tab selection, never authority to load a design or launch a flight.
const KEY='aerodt.flight-lab.open.v1';
const ID=/^lab_[0-9a-f]{24}$/;
// An aircraft of the program itself (KP2A and KP2A-SKID come from 설계 too): it is only ever picked on the shelf of flights,
// by its model and its exterior.
const READY=/^[a-z0-9_]{1,40}$/;
// The two reference aircraft of 설계 carry their own name there.
const REFERENCE=/^KP2A(-SKID)?$/;
const valid=(target,id)=>typeof id==='string'&&(ID.test(id)||(target==='design'&&/^preset_[a-z0-9_]{1,32}$/.test(id))||
  ((target==='design'||target==='test')&&REFERENCE.test(id)));
// Where a design is handed over to: 검증 비행 and 형상 설계 in 설계, the page of 비행 시뮬레이션 with the design picked on
// its shelf.
const where={test:'#/uam/flight_design/check',design:'#/uam/flight_design',drone:'#/uam/flight_map/plan'};
// The app hears this and takes the design over in the same page (app.js). It answers by preventing the default. A
// design opened by its address has no app around it (solutions/aam/aircraft_analysis/ui/entry.js): then the page is
// opened again at the address, once.
export const DESIGN_EVENT='aerodt-open-design';
export function openDesign(window,target,id,exterior){
  const ready=target==='drone'&&!!exterior&&READY.test(id);
  if(!(ready||valid(target,id))||!Object.hasOwn(where,target))return;
  const detail={target,id,...(ready?{exterior}:{})};
  window.sessionStorage.setItem(KEY,JSON.stringify({...detail,at:Date.now()}));
  const Event=window.CustomEvent;
  if(Event&&window.dispatchEvent&&!window.dispatchEvent(new Event(DESIGN_EVENT,{cancelable:true,detail})))return;
  // A step of its own in the history, as every way to another page: the browser's back leads to the design.
  window.history.pushState(null,'',where[target]);
  window.location.reload();
}
function taken(window,target){
  try{
    const request=JSON.parse(window.sessionStorage.getItem(KEY));
    if(request?.target!==target)return null;
    window.sessionStorage.removeItem(KEY);
    const age=Date.now()-request.at;
    return age>=0&&age<120000?request:null;
  }catch{return null;}
}
export function wantedDesign(window,target){
  const id=taken(window,target)?.id;
  return valid(target,id)?id:null;
}
// The same for the shelf of 비행 시뮬레이션 when the program is loaded anew: what was made in 설계 is picked there.
export function wantedPick(window){
  const {id,exterior}=taken(window,'drone')??{};
  return valid('drone',id)||typeof exterior==='string'&&READY.test(id)?{modelId:id,...(exterior?{exterior}:{})}:null;
}
export const labId=id=>typeof id==='string'&&ID.test(id);
