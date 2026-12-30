import {iconNode} from './icons.js';

let pending,closing,until=0;
export const researchOpen=()=>Date.now()<until;
// Whether this browser has opened 연구실 before: only then it has a row in the sidebar (otherwise in the menu and the search).
const KNOWN='aerodt.research.opened';
export function researchKnown(storage=globalThis.localStorage){try{return researchOpen()||storage?.getItem(KNOWN)==='1';}catch{return researchOpen();}}
// A room opened by its address is left by loading the program: 연구실 stays open on the way to its list, this once.
export const carryResearch=(history,address)=>history.replaceState({research:until},'',address);
export function carriedResearch(history){
  const at=Number(history?.state?.research);
  if(!at)return false;
  history.replaceState(null,'');until=at;
  return researchOpen();
}
export function lockResearch(){
  if(!until)return;
  until=0;
  closing=fetch('/api/v1/research/lock',{method:'POST',cache:'no-store',keepalive:true,
    headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});
}
export function requestResearch(document,language){
  if(pending)return pending;
  const t=(ko,en)=>language==='en'?en:ko;
  const modal=document.createElement('dialog');
  modal.className='research-access';modal.setAttribute('aria-labelledby','research-title');
  const form=document.createElement('form');
  const title=document.createElement('h2');title.id='research-title';title.textContent=t('연구실','Research Lab');
  const label=document.createElement('label');label.htmlFor='research-code';
  label.textContent=t('비밀번호 네 자리','Four-digit password');
  const input=document.createElement('input');
  Object.assign(input,{id:'research-code',type:'password',inputMode:'numeric',maxLength:4,
    autoComplete:'off',pattern:'[0-9]{4}',required:true,placeholder:'••••',autofocus:true});
  const status=document.createElement('p');status.role='status';status.setAttribute('aria-live','polite');
  const actions=document.createElement('div');
  const back=document.createElement('button'),unlock=document.createElement('button');
  back.type='button';back.textContent=t('취소','Cancel');back.className='adt-btn';
  unlock.type='submit';unlock.textContent=t('열기','Unlock');unlock.disabled=true;unlock.className='adt-btn adt-btn--primary';
  actions.append(back,unlock);form.append(iconNode(document,'lab'),title,label,input,status,actions);
  modal.append(form);document.body.append(modal);
  pending=new Promise(resolve=>{
    const controller=new AbortController();
    let passed=false;
    // The browser's back takes the question along with the page it stood on.
    const left=()=>modal.close(),view=document.defaultView;view?.addEventListener?.('popstate',left);
    modal.onclose=()=>{
      view?.removeEventListener?.('popstate',left);
      controller.abort();input.value='';modal.remove();pending=null;
      if(passed){until=Date.now()+30*60*1000;try{globalThis.localStorage?.setItem(KNOWN,'1');}catch{/* For this visit only. */}}
      resolve(passed);
    };
    back.onclick=()=>modal.close();
    input.oninput=()=>{
      input.value=input.value.replace(/[^0-9]/g,'').slice(0,4);
      status.textContent='';unlock.disabled=input.value.length!==4;
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(unlock.disabled||!/^\d{4}$/.test(input.value))return;
      input.disabled=unlock.disabled=true;
      try{
        if(closing)await closing;
        const response=await fetch('/api/v1/research/unlock',{method:'POST',cache:'no-store',signal:controller.signal,
          headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:input.value})});
        if(response.ok&&(await response.json()).open===true&&modal.open){
          passed=true;modal.close();return;
        }
        status.textContent=response.status===429?t('1분 뒤 다시 시도','Try again in one minute'):
          response.status===403?t('비밀번호 불일치','Wrong password'):
          t('연구실 접근 설정 없음','Research Lab access is not set up');
      }catch{status.textContent=t('연결 실패, 다시 시도','Connection failed, try again');}
      input.value='';input.disabled=false;input.focus();
    };
  });
  modal.showModal();input.focus();
  return pending;
}
