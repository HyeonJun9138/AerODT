// Which card on home's ring of domains lists a solution (shell/domain_carousel.js). A solution's
// own `domain` is what it runs in: its address, its map, its server routes. Its home domain is
// only where home shows it. Cinema runs in the library domain.
// The catalogue gives `home_domain`; a catalogue from an older server does not, and then the
// solution's own domain stands.
export const homeDomainOf=solution=>solution?.home_domain??solution?.domain??null;

// Keep earlier bookmarks and installations that ship only a single collection usable.
export const oldCollection=(domain,id)=>domain==='library'&&['uam','drone','satellite'].includes(id);
export function cinemaCatalog(catalog){
  if(!catalog?.solutions?.some(s=>s.domain==='library'&&s.id==='cinema'&&s.state==='ready'))return catalog;
  return {...catalog,solutions:catalog.solutions.filter(s=>!oldCollection(s.domain,s.id))};
}

// The solutions one home domain lists, in their order there.
export function solutionsOf(catalog,home){
  return (catalog?.solutions??[]).filter(solution=>homeDomainOf(solution)===home)
    .map((solution,index)=>({solution,index}))
    .sort((a,b)=>(a.solution.order??99)-(b.solution.order??99)||a.index-b.index)
    .map(({solution})=>solution);
}

// AAM is one program in three parts (docs/adr/20261226_aam_frame.md): 설계 makes one aircraft, 비행 시뮬레이션 flies one,
// 운용 runs many. 연구실 stands beside them behind its number. Going between them asks nothing and reloads nothing.
export const AAM_PARTS=Object.freeze(['flight_design','drone','uam']);
const AAM_FIELDS=new Set([...AAM_PARTS,'flight_lab','aam']);
export const isAam=home=>AAM_FIELDS.has(home);
// Satellite and Cinema are fields of their own: only a change into or out of one of them leaves running work behind.
export const sameField=(a,b)=>a===b||(isAam(a)&&isAam(b));

// Which part a screen belongs to. The KP-2 flight room runs inside VehicleTwin, whose other screens (기체 연결 시험)
// stay in 운용 and keep their number: the one screen that lives elsewhere than its solution.
const elsewhere=Object.freeze({'uam/flight_test_twin/vdt':'drone'});
export function partOf(solution,item=null){
  if(!solution)return null;
  return elsewhere[[solution.domain,solution.id,item?.id].join('/')]??homeDomainOf(solution);
}
