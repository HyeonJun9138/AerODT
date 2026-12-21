import {readFileSync} from 'node:fs';

const root=new URL('../../../',import.meta.url);
const routes=JSON.parse(readFileSync(new URL('platform/web/solution_asset_paths.json',root),'utf8'));
const folders={
  '/static/':'platform/web/',
  '/platform/web/':'platform/web/',
  '/visualization/':'visualization/web/',
  '/communication/':'communication/browser/',
};

export function browserResourceUrl(reference,base){
  const url=new URL(reference,base);
  if(url.origin===new URL(base).origin&&url.pathname.startsWith('/platform/web/')){
    url.pathname='/static/'+url.pathname.slice('/platform/web/'.length);
  }
  return url;
}

export function browserResourceFile(pathname){
  for(const {previous,current,file,previous_entries=[]} of routes){
    const entry=previous_entries.find(name=>pathname==='/static/'+name.split('/').at(-1));
    if(entry)return new URL(current.slice(1)+'/'+entry,root);
    if(file&&pathname===previous)return new URL(current.slice(1),root);
    if(!file&&pathname.startsWith(previous+'/')){
      return new URL(current.slice(1)+pathname.slice(previous.length),root);
    }
  }
  for(const [prefix,folder] of Object.entries(folders)){
    if(pathname.startsWith(prefix))return new URL(folder+pathname.slice(prefix.length),root);
  }
  if(routes.some(({current,file})=>file?pathname===current:pathname.startsWith(current+'/'))){
    return new URL(pathname.slice(1),root);
  }
  return null;
}

export function platformWebResource(reference){
  if(reference.startsWith('.'))return new URL(reference,new URL('platform/web/',root));
  return browserResourceFile('/static/'+reference);
}
