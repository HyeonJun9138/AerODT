// Fetches and unpacks the monitored day's tracks beside the page's main thread (watch_tracks.js). A message without an
// address takes a request back.
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
import {packTracks} from './watch_tracks.js';

joinWorkspace();
const asked=new Map();
self.onmessage=async({data:{id,url}})=>{
  if(!url){asked.get(id)?.abort();return;}
  const request=new AbortController();
  asked.set(id,request);
  try{
    const response=await fetch(url,{signal:request.signal});
    if(!response.ok)throw new Error(String(response.status));
    const slice=packTracks(await response.json());
    self.postMessage({id,slice},Object.values(slice.columns).map(column=>column.buffer));
  }catch{self.postMessage({id});}
  finally{asked.delete(id);}
};
