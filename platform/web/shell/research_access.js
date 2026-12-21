import {iconNode} from './icons.js';

let pending,closing,until=0;
export const researchOpen=()=>Date.now()<until;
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
  const title=document.createElement('h2');title.id='research-title';title.textContent=t('연구','Research');
  const label=document.createElement('label');label.htmlFor='research-code';
  label.textContent=t('접근 비밀번호 네 자리를 입력하세요.','Enter the four-digit access PIN.');
  const input=document.createElement('input');
  Object.assign(input,{id:'research-code',type:'password',inputMode:'numeric',maxLength:4,
    autoComplete:'off',pattern:'[0-9]{4}',required:true,placeholder:'····',autofocus:true});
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
    modal.onclose=()=>{
      controller.abort();input.value='';modal.remove();pending=null;
      if(passed)until=Date.now()+30*60*1000;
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
        status.textContent=response.status===429?t('1분 뒤에 다시 시도하세요.','Try again in one minute.'):
          response.status===403?t('비밀번호가 일치하지 않습니다.','Incorrect PIN.'):
          t('연구 기능의 접근 설정을 확인하세요.','Check the research access settings.');
      }catch{status.textContent=t('연결을 확인하고 다시 시도하세요.','Check the connection and try again.');}
      input.value='';input.disabled=false;input.focus();
    };
  });
  modal.showModal();input.focus();
  return pending;
}
