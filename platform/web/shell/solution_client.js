// Reads the solution catalogue the server builds from its manifests.
export const SOLUTIONS_URL='/api/v1/solutions';

// Nothing on the home can be chosen without this list. A server that has just started, or a busy computer, can answer
// later than one request waits: ask again by itself, with growing pauses, and give the failure to the page only then.
const PAUSES_MS=[1000,2000,4000,8000];
const pause=(ms,signal)=>new Promise((resolve,reject)=>{
  const stop=()=>{globalThis.clearTimeout(timer);reject(signal.reason);};
  const timer=globalThis.setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
  signal?.addEventListener('abort',stop,{once:true});
});
// A refusal stays a refusal; a lost, late or overloaded answer can be right the next time.
const passing=error=>!error?.status||error.status>=500||error.status===408||error.status===429;

async function askAgain(getJSON,{signal,pauses=PAUSES_MS,wait=pause}={}){
  for(let turn=0;;turn++){
    try{return await getJSON(SOLUTIONS_URL);}
    catch(error){
      if(signal?.aborted||turn>=pauses.length||!passing(error))throw error;
      await wait(pauses[turn],signal);
    }
  }
}
export async function loadSolutions(getJSON,options){
  const body=await askAgain(getJSON,options);
  if(body?.schema_version!==1||!Array.isArray(body.solutions))throw new Error('알 수 없는 솔루션 목록 형식');
  return body;
}
export function moduleLabeller(catalog){
  const labels=new Map((catalog?.modules??[]).map(module=>[module.id,module.label]));
  return id=>labels.get(id)??id;
}
