// How the map's sky, light and air are drawn, as the three things a person chooses:
// the look, the time of day and the weather. The numbers behind each choice live with
// the renderer (scene_look.js); this is only the row of buttons and what was picked.
//
// Only visual choices persist. A domain may add a separate set of launch
// controls. Its snapshot is never written to the display preference.
//
// Two parts, one state (2026-12-17, the owner: the graphics settings were scattered, some of them inside the weather
// window). `parts.environment` is what the air is doing (time of day, weather, and a domain's own conditions) and is
// what the 날씨와 시간 window shows; `parts.graphics` is how it is drawn (look, quality, distant-edge smoothing) and
// sits with the other graphics settings. `row` holds both, in that order, for a place that shows them together.
import {buildElement} from './dom_builder.js';
import {iconNode} from './shell/icons.js';

const KEY='aerodt.scene-look.v1';
const ROWS=[['style','표현'],['time','시간대'],['weather','날씨'],['season','계절'],['quality','화질']];
const NOTES={
  realistic:'하늘, 빛, 먼 거리 흐림을 함께 표현 (표시만 변경, 비행과 시뮬레이션 시각은 그대로)',
  classic:'대기 표현 없이 지도를 또렷하게, 조명은 아래 태양 조명에서 선택',
};

// `choices` is {style, time, weather}, each a table of id -> {label}; `normalize` makes
// a stored or partial choice whole; `defaults` is what a browser with no choice gets.
export function sceneLookSetting({document,storage,choices,normalize,defaults,apply=()=>{},extension=null,visualOnly=false,language='ko',choiceLabel=(_id,item)=>item.label}={}) {
  const en=language==='en';
  // A flight room stores its own visual preference. It must never import
  // a station or write the planner's next departure conditions.
  if(visualOnly||storage===false)storage=null;
  else try {storage??=globalThis.localStorage;} catch {}
  let saved;
  try {saved=JSON.parse(storage?.getItem(KEY)||'null');} catch { /* an unreadable choice is no choice */ }
  let value=normalize({...defaults,...(saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{})});
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  if(extension||visualOnly)delete value.station;
  const groups=new Map();
  const visual=()=>extension?.visual(value)??value;
  const selected=(look,key)=>key==='season'?(look.season??'auto'):look[key];
  const refresh=()=>{paint();apply({...visual()});};
  const set=(key,id)=>{
    if(key==='weather'&&extension?.locked)return false;
    if(key==='softEdges'){
      if(typeof id!=='boolean'||id===(value.softEdges!==false))return false;
    }else if(selected(visual(),key)===id||!Object.hasOwn(choices[key]??{},id))return false;
    if(key==='weather')extension?.select(id);
    value=normalize({...value,[key]:id});
    try {storage?.setItem(KEY,JSON.stringify(value));} catch { /* still applied to this tab */ }
    refresh();
    if(key==='weather'||key==='style')extension?.onChange();
    return true;
  };
  // Left and right walk a group the way a radio group is walked.
  const step=(key,event)=>{
    const move={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(!move)return;
    const ids=Object.keys(choices[key]),next=ids[(ids.indexOf(selected(visual(),key))+move+ids.length)%ids.length];
    event.preventDefault?.();
    if(set(key,next))groups.get(key).buttons.find(button=>button.getAttribute('data-choice')===next)?.focus?.();
  };
  // What a look does is said on hover over its choice, not as a line under the rows.
  for(const [key,ko] of ROWS){
    if(!choices[key]||(visualOnly&&key==='style'))continue;
    const label=en?({style:'Style',time:'Time of day',weather:'Weather',season:'Season',quality:'Quality'})[key]:ko;
    const buttons=Object.entries(choices[key]).map(([id,item])=>el('button',
      {type:'button',role:'radio','data-choice':id,text:choiceLabel(id,item),title:key==='style'?(extension&&id==='realistic'?'도시의 빛, 구름과 시정을 함께 표현':NOTES[id]):undefined,onclick:()=>set(key,id),onkeydown:event=>step(key,event)}));
    const row=el('div',{class:'scene-row','data-scene-row':key},el('span',{class:'scene-row-label',text:label}),
      el('div',{class:'scene-choices',role:'radiogroup','aria-label':label},...buttons));
    groups.set(key,{row,buttons});
  }
  const distance=el('strong'),coverage=el('strong'),purpose=el('span');
  const note=el('div',{class:'scene-conditions','aria-live':'polite'},
    el('span',{text:en?'Visibility':'시정'}),distance,el('span',{text:en?'Cloud cover':'구름량'}),coverage,purpose);
  const edges=el('button',{class:'scene-edges adt-switch',type:'button',role:'switch',onclick:()=>set('softEdges',value.softEdges===false)},
    el('span',{text:en?'Smooth distant edges':'원거리 윤곽 보정'}),el('i'));
  const rowOf=key=>groups.get(key)?.row;
  const environment=el('section',{class:'scene-look scene-look-part','data-scene-part':'environment','aria-label':en?'Weather and time':'날씨와 시간'},
    rowOf('time'),rowOf('weather'),rowOf('season'),note,extension?.row);
  const graphics=el('section',{class:'scene-look scene-look-part','data-scene-part':'graphics','aria-label':en?'Graphics':'그래픽'},
    rowOf('quality'),rowOf('style'),edges);
  const row=el('section',{class:'scene-look','aria-label':en?'Scene appearance':'장면 표현'},environment,graphics);
  function paint(){
    const plain=value.style!=='realistic';
    extension?.paint(value);
    const drawn=visual();
    const weather=extension?.conditions(drawn)??choices.weather[drawn.weather];
    purpose.textContent=extension?.note??(en?'Display only':'표시만 변경');
    note.hidden=plain;
    edges.hidden=plain;
    edges.setAttribute('aria-checked',String(value.softEdges!==false));
    distance.textContent=(weather.visibility/1000)+' km';
    coverage.textContent=Math.round(weather.coverage*100)+'%';
    for(const [key,{row,buttons}] of groups){
      // A time of day and a weather are only something to choose while the air is drawn.
      const locked=key==='weather'&&!!extension?.locked;
      const idle=locked||(plain&&key!=='style'&&key!=='season');
      row.setAttribute('data-idle',String(idle));
      // A switched-off row says why on hover.
      if(idle)row.setAttribute('title',locked?'비행에 적용된 기상': '사실적 표현에서 고름');else row.removeAttribute('title');
      for(const button of buttons){
        const chosen=button.getAttribute('data-choice')===selected(drawn,key);
        button.setAttribute('aria-checked',String(chosen));
        if(visualOnly)button.setAttribute('data-sound',chosen?'none':'ui.tab');
        button.setAttribute('tabindex',chosen&&!idle?'0':'-1');
        button.disabled=idle;
        if(idle)button.setAttribute('disabled','');else button.removeAttribute('disabled');
      }
    }
  }
  extension?.attach(value,refresh);
  paint();
  return {row,parts:{environment,graphics},set,buttons:[...groups.values()].flatMap(group=>group.buttons),get value() {return {...visual()};},
    // A new weather observation repaints the controls without becoming a user edit.
    reflect(input){value=normalize(input);paint();},
    // The map arrives after the panel is built: it is told the stored choice at once.
    attach(next) {apply=next;apply({...visual()});}};
}

// Lend the existing settings controls to the shortcut. A departure lock,
// pending edit or weather change is still owned by the original controller.
// The window shows the environment part only: how the scene is drawn is a graphics setting, not weather.
export function weatherDialog({document, control, home=null, language='ko', windHint=''}) {
  const lent=control.parts?.environment??control.row;
  let from=null;
  const en=language==='en', title=en?'Weather and time':'날씨와 시간';
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const dialog=el('dialog',{class:'scene-weather','aria-label':title});
  const close=el('button',{class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn',type:'button',
    'aria-label':en?'Close':'닫기',onclick:()=>dialog.close()},iconNode(document,'close',{size:16}));
  dialog.append(el('header',{},iconNode(document,'sun',{size:18}),el('h2',{text:title}),close));
  if(!home)dialog.append(lent);
  if(windHint)dialog.append(el('p',{class:'scene-wind-note',text:windHint}));
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const rect=dialog.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();
  });
  // Given back to where it was taken from, in its place.
  if(home)dialog.addEventListener('close',()=>{
    if(dialog.open||dialog.isConnected===false)return;
    if(from?.parent)from.parent.insertBefore(lent,from.next&&from.next.parentNode===from.parent?from.next:null);
    else home.append(lent);
    from=null;
  });
  return {dialog,open(){
    if(home){from={parent:lent.parentNode??null,next:lent.nextSibling??null};dialog.append(lent);}
    dialog.showModal();
    // The window itself takes focus: a ring on its chosen time of day read as a second mark beside the raised one
    // (2026-12-17). The keyboard goes on from here into the window with Tab.
    dialog.tabIndex=-1;dialog.focus?.({preventScroll:true});
  }};
}
