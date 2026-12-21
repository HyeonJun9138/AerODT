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
