// Address of a screen: #/<domain>/<solution>, or #/<domain>/<solution>/<mode> for a mode of a solution. An address naming a solution is
// an explicit choice, so a reload returns to the same workspace. Nothing in
// browser storage ever chooses for the user.
const SEGMENT=/^[a-z][a-z0-9_]{0,40}$/;

// pagehide releases the globe, studios, dialogs and control connections. A
// browser history restore can bring their old DOM back without rerunning boot.
// Arm recovery only after teardown, never on an ordinary hide/show of a tab.
export function recoverPageOnReturn(win){
  win.addEventListener('pagehide',()=>{
    const resume=()=>{
      win.removeEventListener('pageshow',resume);
      win.document.removeEventListener('visibilitychange',visible);
      win.location.reload();
    };
    const visible=()=>{if(!win.document.hidden)resume();};
    win.addEventListener('pageshow',resume);
    win.document.addEventListener('visibilitychange',visible);
  },{once:true});
}

// A panel is an explicit navigation target. It cannot execute a command.
const panelAllowed=({domain,solution,item},panel)=>domain==='uam'&&solution==='design_analysis'&&
  item==='operations'&&['single','multi','records','analysis'].includes(panel);

export function parseRoute(hash){
  const parts=String(hash??'').replace(/^#\/?/,'').split('/').filter(Boolean);
  if(!parts.length||parts[0]==='home')return {view:'home'};
  const [domain,solution,item]=parts;
  if(!SEGMENT.test(domain)||(solution!==undefined&&!SEGMENT.test(solution)))return {view:'home'};
  // Preserve the old group bookmark without changing any workspace identifiers.
  if(!solution)return {view:'home',domain:domain==='aircraft'?'aam':domain};
  if(domain==='drone'&&solution==='flight_sim'&&item==='vdt')return {view:'workspace',domain:'uam',solution:'flight_test_twin',item:'vdt'};
  const result={view:'workspace',domain,solution};
  if(item&&SEGMENT.test(item))result.item=item;
  if(parts.length===4&&panelAllowed(result,parts[3]))result.panel=parts[3];
  return result;
}

export function requiresSharedGlobe({domain,solution}){
  // Obsolete and unknown bookmarks fall back to the picker even without terrain access.
  return domain==='satellite'||(domain==='uam'&&!['flight_test_twin','flight_lab'].includes(solution));
}

export function formatRoute({view='home',domain,solution,item,panel}={}){
  if(view==='workspace'&&domain&&solution){
    const path=item?`#/${domain}/${solution}/${item}`:`#/${domain}/${solution}`;
    return panelAllowed({domain,solution,item},panel)?path+'/'+panel:path;
  }
  return domain?`#/${domain}`:'#/home';
}
// Writes the address without adding a history step for every switch.
export function writeRoute(route,{location=globalThis.location,history=globalThis.history}={}){
  const hash=formatRoute(route);
  if(location?.hash===hash)return hash;
  try{history?.replaceState?.(null,'',hash);}catch{if(location)location.hash=hash;}
  return hash;
}
