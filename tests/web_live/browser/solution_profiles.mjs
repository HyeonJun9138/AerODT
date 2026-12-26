import {readFileSync,readdirSync} from 'node:fs';

const root=new URL('../../../solutions/',import.meta.url);

export function solutionProfiles(){
  const profiles=[];
  for(const group of ['aam','satellite','cinema']){
    const folder=new URL(group+'/profiles/',root);
    for(const entry of readdirSync(folder,{withFileTypes:true})){
      if(!entry.isDirectory())continue;
      const path=new URL(entry.name+'/solution.json',folder);
      const profile=JSON.parse(readFileSync(path,'utf8'));
      profiles.push({...profile,id:profile.solution});
    }
  }
  return profiles;
}

// The catalogue as the server gives it out (solutions/registry.py describe): what opens a screen is ready. The
// galleries of an older installation are listed under their field.
export function solutionCatalog(){
  const ready=solutionProfiles().filter(s=>s.domain!=='library').map(s=>{
    for(const stage of s.stages??[])for(const item of stage.items)item.state??=item.opens?'ready':'planned';
    return {...s,state:s.entry==='planned'?'planned':s.needs_link?'needs_link':'ready'};
  });
  const order=['uam','drone','satellite'];
  ready.sort((a,b)=>order.indexOf(a.domain)-order.indexOf(b.domain));
  return {solutions:[...ready,...order.map(id=>({
    domain:'library',id,home_domain:id,entry:'studio',state:'ready',label:'Library',order:90,
    stages:[{items:[{id:'viewer',opens:'model_gallery',state:'ready'}]}],
  }))]};
}
