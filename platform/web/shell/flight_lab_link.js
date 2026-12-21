// A short-lived, same-tab selection, never authority to load a design or launch a flight.
const KEY='aerodt.flight-lab.open.v1';
const ID=/^lab_[0-9a-f]{24}$/;
const valid=(target,id)=>typeof id==='string'&&(ID.test(id)||(target==='design'&&/^preset_[a-z0-9_]{1,32}$/.test(id)));
const where={test:'#/uam/flight_lab',design:'#/uam/flight_design',drone:'#/drone/flight_sim/fly',aam:'#/uam/design_analysis/operations/single',cinema:'#/library/cinema'};
export function openDesign(window,target,id){
  if(!valid(target,id)||!Object.hasOwn(where,target))return;
  window.sessionStorage.setItem(KEY,JSON.stringify({target,id,at:Date.now()}));
  window.history.replaceState(null,'',where[target]);
  window.location.reload();
}
export function wantedDesign(window,target){
  try{
    const request=JSON.parse(window.sessionStorage.getItem(KEY));
    if(request?.target!==target)return null;
    window.sessionStorage.removeItem(KEY);
    const age=Date.now()-request.at;
    return age>=0&&age<120000&&valid(target,request.id)?request.id:null;
  }catch{return null;}
}
export const labId=id=>typeof id==='string'&&ID.test(id);
