// The list under the name in the bar: which aircraft stands on the page, by picture and name, and everything that is done
// with an aircraft as a file. This is the one place of new, copy, rename, bring in, take out and delete.
import {endpoint,smart} from '../../aircraft_analysis/ui/instruments.js';
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {ask,button,closeMenu,dialogWindow,openMenu,tiles} from '../../../../platform/web/design_system/parts.js';

export const picture=preset=>`${endpoint}presets/${preset}.png`;
const NAME=/^[\p{L}\p{N}_ .+\-]{1,32}$/u;

export function openAircraft(room,anchor){
  const {document,t,book}=room;
  const grid=(items,label)=>{
    const list=tiles(document,{items,label,value:room.aircraft,onChange:id=>{closeMenu(true);void room.choose(id);}});
    list.root.classList.add('fd-shelf');return {node:list.root};
  };
  const own=book.designs.map(m=>({id:m.id,label:m.design.name,image:m.preview_url??picture(book.presets.find(p=>p.design.airframe===m.design.airframe)?.id)}));
  const draft=!room.reference&&!room.saved&&room.d?[{id:'draft',label:room.d.name,image:picture(room.preset??'kp2a')}]:[];
  const setups=room.twin?.setups()??[];
  openMenu(anchor,()=>[
    {title:t('기준 기체','Reference aircraft')},grid(room.references.map(({id,name,preset})=>({id,label:name,image:picture(preset)})),t('기준 기체','Reference aircraft')),
    ...(setups.length?[{title:t('기체 설정','Aircraft set-up')},...setups]:[]),
    ...(own.length||draft.length?[{title:t('내 설계','My designs')},grid([...draft,...own],t('내 설계','My designs'))]:[]),'rule',
    {icon:'plus',label:t('새 설계','New design'),press:()=>newDesign(room)},
    ...room.fileRows(anchor),
  ],{label:t('기체','Aircraft'),className:'fd-tiles'});
}

// The starting shapes with their pictures: one press begins a design, and it is kept from then on.
export function newDesign(room){
  const {document,t,book}=room,rank=p=>(p.id.startsWith('kp2a')?0:p.design.seats?1:2)*1e6-p.design.mtow_kg;
  const box=dialogWindow(document,{title:t('새 설계','New design'),width:'760px',className:'fd-new',onClose:()=>box.root.remove()});
  const list=tiles(document,{label:t('기본 형상','Starting shapes'),items:[...book.presets].sort((a,b)=>rank(a)-rank(b)).map(p=>({id:p.id,label:room.nameOf(p.design),image:picture(p.id),
    note:smart(p.design.mtow_kg,p.design.mtow_kg<100?1:0)+' kg'+(p.design.seats?', '+p.design.seats+t('인승',' seats'):'')})),
    onChange:id=>{box.close();void room.begin(id);return false;}});
  box.body.append(list.root);box.open();
}

// Asks for a name. Resolves to it, or to null.
export function askName(document,t,{title,value,action,taken=()=>false}){
  return new Promise(resolve=>{
    let answer=null;
    const box=dialogWindow(document,{title,width:'400px',onClose:()=>{box.root.remove();resolve(answer);}});
    const input=buildElement(document,'input',{type:'text',class:'adt-input',maxlength:'32','aria-label':t('이름','Name'),autocomplete:'off',spellcheck:'false'});
    const said=buildElement(document,'p',{class:'fd-said',role:'alert'});
    const go=button(document,{label:action,kind:'main',press:()=>{
      const name=input.value.trim();
      const problem=!NAME.test(name)?t('사용 가능 문자: 글자, 숫자, 공백, . + - _','Letters, numbers, spaces and . + - _'):taken(name)?t('이미 있는 이름','Name already used'):'';
      said.textContent=problem;
      if(problem){input.focus();return;}
      answer=name;box.close();
    }});
    input.value=value;input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();go.click();}});
    box.body.append(input,said);box.foot.append(button(document,{label:t('취소','Cancel'),press:()=>box.close()}),go);
    box.open();input.focus();input.select();
  });
}

export const sureToDelete=(room,name)=>ask(room.document,{title:room.t(name+' 삭제',`Delete ${name}`),action:room.t('삭제','Delete'),cancel:room.t('취소','Cancel'),danger:true});

// A file taken out of the program and brought in again.
export function saveFile(document,name,text,type='application/json'){
  const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');
  link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
}
export function pickFile(document,accept='.json,.xml'){
  return new Promise(resolve=>{
    const input=document.createElement('input');input.type='file';input.accept=accept;
    input.addEventListener('change',()=>resolve(input.files[0]??null));input.addEventListener('cancel',()=>resolve(null));
    input.click();
  });
}
// What a chosen file holds: an own design, or something for KP-2A (its set-up, its aerodynamic table, a component, a controller).
export function readDesign(text){
  try{
    const file=JSON.parse(text),design=file.design??file;
    return typeof design?.airframe==='string'&&Number.isFinite(design.mtow_kg)&&Number.isFinite(design.length_m)?design:null;
  }catch{return null;}
}
