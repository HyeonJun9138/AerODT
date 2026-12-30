// Another page sends a model to Cinema (기체 설계: 'Cinema에서 촬영'): showInCinema(window,id,go) keeps the choice for this
// tab and opens the page; the page takes it once, when it comes into sight. It only chooses a model of the list.
const KEY='aerodt.cinema.open.v1';
const ID=/^[a-z0-9_]{1,64}$/;
export function showInCinema(window,id,go){
  if(!ID.test(id??''))return false;
  window.sessionStorage.setItem(KEY,JSON.stringify({id,at:Date.now()}));
  go('#/library/cinema/viewer');
  return true;
}
export function takeModel(window){
  try{
    const wanted=JSON.parse(window.sessionStorage.getItem(KEY));
    window.sessionStorage.removeItem(KEY);
    const age=Date.now()-wanted.at;
    return ID.test(wanted.id)&&age>=0&&age<120000?wanted.id:null;
  }catch{return null;}
}
