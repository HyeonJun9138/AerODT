// How the map's sky, light and air are drawn, as the few things a person chooses: the time of day, the weather, how much
// falls, how high the cloud hangs, the season, and how all of it is drawn. The numbers behind each choice live with the
// renderer (scene_look.js); this is only the rows and what was picked.
//
// Only visual choices persist. A domain may add a separate set of launch
// controls. Its snapshot is never written to the display preference.
//
// Two parts, one state (2026-12-17, the owner: the graphics settings were scattered, some of them inside the weather
// window). `parts.environment` is what the air is doing (time of day, weather, and a domain's own conditions) and is
// what the 날씨와 시간 window shows; `parts.graphics` is how it is drawn (look, quality, distant-edge smoothing) and
// sits with the other graphics settings. `row` holds both, in that order, for a place that shows them together.
//
// One window everywhere (2026-12-30, the owner: "시뮬레이션 운영 모드 둘다 다른게 많던데, 그런 날씨 조정도 다 맞춰주고"): the
// operations map, the live monitoring and every flight room show these rows, in this order, and add their own under them.
import {buildElement} from './dom_builder.js';
import {iconNode} from './shell/icons.js';
import {ViewSettings,viewSettingsOf} from './view_settings.js';

const ROWS=[['style','표현','Style'],['time','시간대','Time of day'],['weather','날씨','Weather'],['season','계절','Season'],['quality','화질','Quality']];
// Cloud cover is linear. Height and the rate of precipitation use the weather's own logarithmic steps.
const PERCENT=Object.freeze(Array.from({length:101},(_,i)=>i));
const NUMBERS={
  amount:{ko:'강수량',en:'Precipitation',steps:weather=>weather?.falls?.steps,own:weather=>weather.station[weather.falls.field],
    word:value=>value+' mm/h'},
  coverage:{ko:'구름량',en:'Cloud cover',steps:weather=>Number.isFinite(weather?.coverage)?PERCENT:null,
    own:weather=>Math.round(weather.coverage*100),word:value=>value+'%'},
  ceiling:{ko:'구름 높이',en:'Cloud height',steps:weather=>weather?.ceiling,own:weather=>weather.cloud.base,
    word:value=>value.toLocaleString('ko-KR')+' m'},
};
const NOTES={
  realistic:['하늘, 구름, 빛, 시정 표현','Sky, clouds, light and visibility'],
  classic:['하늘과 대기 표현 없음','No sky and no haze'],
};
// A slider goes through its steps by their proportion: the way from 1 to 2 mm/h is as long as that from 50 to 100.
const REACH=1000;
const placeOf=(steps,value)=>steps===PERCENT?value:Math.round(REACH*Math.log(value/steps[0])/Math.log(steps.at(-1)/steps[0]));
function stepAt(steps,place){
  if(steps===PERCENT)return Math.round(place);
  const value=steps[0]*(steps.at(-1)/steps[0])**(place/REACH);
  return steps.reduce((best,step)=>Math.abs(Math.log(step/value))<Math.abs(Math.log(best/value))?step:best);
}

// How far one sees, written the same way on every screen.
export const sightWords=metres=>metres<1000?Math.round(metres/10)*10+' m':(metres<10000?Math.round(metres/100)/10:Math.round(metres/1000))+' km';
// The look that was chosen, wherever that was, whole: what nobody chose starts the same on every page.
export const storedLook=({settings,normalize,defaults})=>normalize({...defaults,...settings.value.look});
// The word of a choice, in the language of the page.
export const choiceWord=(item,language='ko')=>language==='en'?item.label_en??item.label:item.label;
// A look in a few words, as whatever opens the window names it: 한낮, 비 12 mm/h.
export function lookWords(look,{time,weather},language='ko'){
  const item=weather[look.weather],falls=item.falls&&(look.station?.[item.falls.field]||(look.amount??item.station[item.falls.field]));
  const cover=['fair','broken'].includes(look.weather)?' '+(look.coverage??Math.round(item.coverage*100))+'%':'';
  const sky=item.storm&&look.thunder?item.storm:item;
  const mist=look.mist==='fog'?(language==='en'?'Fog':'안개'):look.mist==='haze'?choiceWord(weather.haze,language):'';
  const description=mist&&!falls?mist:choiceWord(sky,language)+cover+
    (falls?' '+falls+' mm/h':'')+(mist?', '+mist:'');
  return choiceWord(time[look.time],language)+', '+description;
}

// `choices` is {style, time, weather}, each a table of id -> {label}; `normalize` makes
// a stored or partial choice whole; `defaults` is what a browser with no choice gets;
// `conditions` what the air of a look is like ({visibility, coverage}), if the weather's table alone does not say it.
// `settings` is the one record of what was chosen (view_settings.js), the page's unless told; `false` is a screen whose
// sky is a matter of its own (a film), which neither takes a choice from the others nor gives them one.
export function sceneLookSetting({document,settings,storage,choices,normalize,defaults,apply=()=>{},conditions=null,extension=null,language='ko'}={}) {
  const en=language==='en';
  settings=settings===false?new ViewSettings():settings??viewSettingsOf(document,storage);
  let value=normalize({...defaults,...settings.value.look});
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  if(extension)delete value.station;
  const groups=new Map(),sliders=new Map();
  const visual=()=>extension?.visual?.(value)??value;
  // Old saved 'broken' skies and live observations use the same control as 'fair', with their own amount.
  const grouped=choices.weather?.fair&&choices.weather?.broken;
  // Film stages may expose a single list of presets. Flight scenes can
  // combine an overhead layer, an air layer and precipitation.
  const layered=Boolean(choices.weather?.rain?.storm&&grouped);
  const weatherOf=look=>choices.weather?.[look.weather];
  const coverOf=look=>look.coverage??Math.round(weatherOf(look).coverage*100);
  const skyFor=percent=>percent===0?'clear':percent>=95?'cloudy':'fair';
  const mistOf=look=>look.mist??(['fog','haze'].includes(look.weather)?look.weather:'none');
  const fallsOf=look=>weatherOf(look)?.falls?look.weather:'none';
  const selected=(look,key)=>{
    if(key==='season')return look.season??'auto';
    if(layered&&key==='mist')return mistOf(look);
    if(layered&&key==='falls')return fallsOf(look);
    if(key==='weather'){
      if(layered)return skyFor(coverOf(look));
      if(grouped&&look.weather==='broken')return 'fair';
    }
    return look[key];
  };
  const minCover=look=>layered&&weatherOf(look)?.falls?normalize({weather:look.weather,
    amount:numberOf(look,'amount'),thunder:look.thunder,coverage:0}).coverage??0:0;
  // The number a look is drawn with: a station's (a departure that flies, an observation), the chosen one, the weather's own.
  const numberOf=(look,key)=>{
    const weather=weatherOf(look);
    if(!NUMBERS[key].steps(weather))return null;
    const sample=key==='amount'?look.station?.[weather.falls.field]:undefined;
    return sample>0?sample:look[key]??NUMBERS[key].own(weather);
  };
  const watchers=new Set();
  const refresh=()=>{paint();apply({...visual()});extension?.settled?.();say();for(const tell of watchers)tell();};
  let mine=false;
  function keep(chosen){mine=true;try{settings.set({look:chosen});}finally{mine=false;}}
  // Another screen of this page chose.
  function adopt(_value,changed){
    if(mine||!changed.includes('look'))return;
    value=normalize({...defaults,...settings.value.look});
    if(extension)delete value.station;
    extension?.select?.(value.weather,value);
    refresh();
  }
  const set=(key,id)=>{
    const shown=visual(),falls=key==='weather'||key==='amount'||key==='falls';
    const preview=extension?.canPreview;
    let chosen;
    if(key==='thunder'&&layered){
      if(shown.weather!=='rain'||typeof id!=='boolean'||Boolean(shown.thunder)===id)return false;
      chosen={thunder:id||null};
    }else if(key==='falls'&&layered){
      if(!['none','rain','snow'].includes(id)||fallsOf(shown)===id)return false;
      const dry=id==='none',cover=coverOf(shown);
      chosen={weather:dry?skyFor(cover):id,amount:null,thunder:null,
        mist:mistOf(shown)==='none'?null:mistOf(shown),
        coverage:dry||shown.coverage!=null?cover:null,ceiling:shown.ceiling??null};
    }else if(key==='mist'&&layered){
      if(!['none','fog','haze'].includes(id)||mistOf(shown)===id)return false;
      chosen={mist:id==='none'?null:id};
      if(['haze','fog'].includes(shown.weather)){
        chosen.coverage=coverOf(shown);chosen.weather=skyFor(chosen.coverage);
      }
    }else if(key==='sky'&&layered){
      if(!['clear','fair','cloudy'].includes(id)||id===selected(shown,'weather'))return false;
      const wet=fallsOf(shown)!=='none';
      if(wet&&id==='clear'&&!preview)return false;
      chosen=wet&&id==='clear'?{weather:'clear',amount:null,thunder:null,coverage:null}:
        {weather:wet?shown.weather:id,coverage:wet?(id==='cloudy'?100:Math.max(minCover(shown),65)):null,
          mist:mistOf(shown)==='none'?null:mistOf(shown)};
      if(id==='clear')chosen.ceiling=null;
    }else if(key==='softEdges'){
      if(typeof id!=='boolean'||id===(value.softEdges!==false))return false;
      chosen={softEdges:id};
    }else if(Object.hasOwn(NUMBERS,key)){
      const steps=NUMBERS[key].steps(weatherOf(shown));
      if(!steps||!Number.isFinite(id)||id<steps[0]||id>steps.at(-1)||id===numberOf(shown,key))return false;
      // The weather on show may be one an edited departure brought: the number is that weather's.
      chosen={weather:shown.weather,[key]:id};
      if(key==='coverage'&&grouped&&['clear','fair','broken','cloudy'].includes(shown.weather)){
        chosen.weather=skyFor(id);
        if(!id)chosen.ceiling=null;
      }
    }else{
      if((key==='weather'?shown.weather:selected(shown,key))===id||!Object.hasOwn(choices[key]??{},id))return false;
      // Another weather comes with its own amount and its own height.
      chosen=key==='weather'?{weather:id,amount:null,coverage:null,ceiling:null,thunder:null,mist:null}:{[key]:id};
    }
    // Only the weather layer changes in flight. Start with what is on screen,
    // including the actual rain rate, never a station or a previous launch draft.
    if(preview&&(falls||['thunder','sky','mist','coverage','ceiling'].includes(key))){
      const {weather,coverage,ceiling,thunder,mist}=shown;
      extension.preview(normalize({weather,coverage,ceiling,thunder,mist,amount:numberOf(shown,'amount'),...chosen}));
      refresh();
      return true;
    }
    const {station,...rest}=value;
    value=normalize({...rest,...chosen});
    if(value.coverage!=null&&Object.hasOwn(chosen,'coverage'))chosen.coverage=value.coverage;
    if(falls)extension?.select?.(value.weather,value);
    keep(chosen);
    refresh();
    if(falls||key==='style')extension?.onChange?.();
    return true;
  };
  const pick=(key,id)=>set(layered&&key==='weather'?'sky':key,id);
  // Left and right walk a group the way a radio group is walked.
  const step=(key,event)=>{
    const move={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(!move)return;
    const ids=groups.get(key).buttons.filter(button=>!button.disabled).map(button=>button.getAttribute('data-choice'));
    if(!ids.length)return;
    const next=ids[(ids.indexOf(selected(visual(),key))+move+ids.length)%ids.length];
    event.preventDefault?.();
    if(pick(key,next))groups.get(key).buttons.find(button=>button.getAttribute('data-choice')===next)?.focus?.();
  };
  // What a look does is said on hover over its choice, not as a line under the rows.
  const rows=layered?[...ROWS,['falls','강수','Precipitation'],['mist','시정','Visibility']]:ROWS;
  const options={...choices};
  if(layered){
    const {clear,fair,cloudy,rain,snow,haze}=choices.weather;
    options.weather={clear,fair,cloudy};
    options.falls={none:{label:'없음',label_en:'None'},rain,snow};
    options.mist={none:{label:'자동',label_en:'Auto'},haze,fog:{label:'안개',label_en:'Fog'}};
  }
  for(const [key,ko,english] of rows){
    if(!options[key])continue;
    const label=en?english:ko;
    const entries=Object.entries(options[key]);
    const buttons=entries.filter(([id])=>!(grouped&&key==='weather'&&id==='broken')).map(([id,item])=>el('button',
      {type:'button',role:'radio','data-choice':id,text:choiceWord(item,language),title:key==='style'?NOTES[id]?.[en?1:0]:undefined,onclick:()=>pick(key,id),onkeydown:event=>step(key,event)}));
    const caption=layered&&key==='weather'?(en?'Sky':'하늘'):label;
    const row=el('div',{class:'scene-row','data-scene-row':key},el('span',{class:'scene-row-label',text:caption}),
      el('div',{class:'scene-choices',role:'radiogroup','aria-label':caption},...buttons));
    groups.set(key,{row,buttons});
  }
  // The weather's numbers: a slider and the value beside it, the one the picture is drawn with. The row of a number
  // the chosen weather does not have folds away.
  for(const [key,number] of Object.entries(NUMBERS)){
    if(!Object.values(choices.weather??{}).some(number.steps))continue;
    const label=en?number.en:number.ko;
    const output=el('output',{class:'scene-number'});
    const input=el('input',{type:'range',min:0,max:key==='coverage'?100:REACH,step:1,'aria-label':label,'data-scene-number':key,
      oninput:()=>{const steps=number.steps(weatherOf(visual()));if(steps)set(key,stepAt(steps,Number(input.value)));},
      onkeydown:event=>{
        const steps=number.steps(weatherOf(visual())),now=numberOf(visual(),key);
        const move={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1,PageUp:3,PageDown:-3,Home:-steps?.length,End:steps?.length}[event.key];
        if(!move||!steps)return;
        event.preventDefault?.();
        const at=move>0?steps.findLastIndex(value=>value<=now):steps.findIndex(value=>value>=now);
        set(key,steps[Math.max(0,Math.min(steps.length-1,at+move))]);
      }});
    const caption=el('span',{class:'scene-row-label',text:label});
    const row=el('div',{class:'scene-row scene-row--number','data-scene-row':key},caption,input,output);
    sliders.set(key,{...number,caption,row,input,output,fold:el('div',{class:'scene-fold'},el('div',{},row))});
  }
  const distance=el('strong'),purpose=el('span');
  const note=el('div',{class:'scene-conditions','aria-live':'polite'},
    el('span',{text:en?'Visibility':'시정'}),distance,purpose);
  const edges=el('button',{class:'scene-edges adt-switch',type:'button',role:'switch',onclick:()=>set('softEdges',value.softEdges===false)},
    el('span',{text:en?'Smooth distant edges':'원거리 윤곽 보정'}),el('i'));
  const rowOf=key=>groups.get(key)?.row;
  const thunder=layered?el('button',{class:'scene-thunder adt-switch',type:'button',role:'switch','data-choice':'storm',
    onclick:()=>set('thunder',!visual().thunder)},el('span',{text:en?'Thunder and lightning':'천둥과 번개'}),el('i')):null;
  const environment=el('section',{class:'scene-look scene-look-part','data-scene-part':'environment','aria-label':en?'Weather and time':'날씨와 시간'},
    rowOf('time'),rowOf('season'),extension?.windPanel,rowOf('weather'),sliders.get('coverage')?.fold,sliders.get('ceiling')?.fold,
    rowOf('falls'),sliders.get('amount')?.fold,thunder,rowOf('mist'),note,extension?.row);
  const graphics=el('section',{class:'scene-look scene-look-part','data-scene-part':'graphics','aria-label':en?'Graphics':'그래픽'},
    rowOf('quality'),rowOf('style'),edges);
  const row=el('section',{class:'scene-look','aria-label':en?'Scene appearance':'장면 표현'},environment,graphics);
  // A row that cannot be set now is dimmed, and says why on hover.
  function idle(row,why){
    row.setAttribute('data-idle',String(Boolean(why)));
    if(why)row.setAttribute('title',why);else row.removeAttribute('title');
  }
  function enable(control,on){
    control.disabled=!on;
    if(on)control.removeAttribute('disabled');else control.setAttribute('disabled','');
  }
  // What the sky on show is there for. An observation needs no word.
  function say(){purpose.textContent=extension?.note??(en?'Display only':'표시만 변경');}
  function paint(){
    const plain=value.style!=='realistic';
    extension?.paint?.(value);
    const drawn=visual();
    const weather=(extension?.conditions??conditions)?.(drawn)??weatherOf(drawn);
    say();
    note.hidden=plain;
    edges.hidden=plain;
    edges.setAttribute('aria-checked',String(value.softEdges!==false));
    distance.textContent=sightWords(weather.visibility);
    const choose=plain?(en?'For the realistic style':'사실적 표현에서 선택'):'';
    if(thunder){
      thunder.hidden=drawn.weather!=='rain';
      thunder.setAttribute('aria-checked',String(!thunder.hidden&&Boolean(drawn.thunder)));
      enable(thunder,!thunder.hidden&&!plain);
    }
    for(const [key,{row,buttons}] of groups){
      // A time of day and a weather are only something to choose while the air is drawn.
      const why=key!=='style'&&key!=='season'&&choose||'';
      idle(row,why);
      for(const button of buttons){
        const chosen=button.getAttribute('data-choice')===selected(drawn,key);
        button.setAttribute('aria-checked',String(chosen));
        button.setAttribute('data-sound',chosen?'none':'ui.tab');
        button.setAttribute('tabindex',chosen&&!why?'0':'-1');
        const clear=layered&&key==='weather'&&button.getAttribute('data-choice')==='clear';
        const wet=clear&&fallsOf(drawn)!=='none';
        if(clear)button.title=!wet?'':extension?.canPreview?(en?'Stops precipitation':'강수도 함께 그칩니다'):
          (en?'Turn off precipitation first':'강수를 끄면 맑음을 선택할 수 있습니다');
        enable(button,!why&&(!wet||extension?.canPreview));
      }
    }
    for(const [key,{fold,caption,row,input,output,steps,word}] of sliders){
      const list=steps(weatherOf(drawn)),why=choose;
      fold.setAttribute('data-off',String(!list));
      idle(row,why);
      enable(input,Boolean(list)&&!why);
      // A row on its way out keeps the number it had.
      if(!list)continue;
      if(key==='coverage'){
        const minimum=minCover(drawn);
        // Keep percentages on a fixed 0–100 scale. The renderer constrains
        // the chosen value and the thumb follows the effective cloud cover.
        input.setAttribute('aria-valuemin',String(minimum));
        row.title=minimum?(en?'Minimum cloud cover ':'최소 구름량 ')+minimum+'%':'';
      }
      if(key==='amount'){
        const snow=drawn.weather==='snow';
        caption.textContent=snow?(en?'Snow':'강수량(눈)'):(en?'Rainfall':'강우량');
        row.setAttribute('title',snow?(en?'Snow (water equivalent)':'강수량(눈을 물로 환산)'):caption.textContent);
      }
      // The map translates visible text in place, but leaves the controls' accessible names alone.
      const english=en||document.documentElement?.lang==='en';
      const spoken=key==='amount'&&drawn.weather==='snow'?(english?'Snow (water equivalent)':'강수량(눈을 물로 환산)'):
        key==='amount'?(english?'Rainfall':'강우량'):NUMBERS[key][english?'en':'ko'];
      input.setAttribute('aria-label',spoken);
      const now=numberOf(drawn,key);
      // The knob stays where the hand holds it as long as it stands for the same step.
      if(input.getAttribute('data-steps')!==list.length+'/'+list.at(-1)||stepAt(list,Number(input.value))!==now){
        input.value=String(placeOf(list,Math.max(list[0],Math.min(list.at(-1),now))));
        input.setAttribute('data-steps',list.length+'/'+list.at(-1));
      }
      output.textContent=word(now);
      input.setAttribute('aria-valuetext',word(now));
    }
  }
  extension?.attach?.(value,refresh);
  paint();
  const unwatch=settings.watch(adopt);
  return {row,parts:{environment,graphics},set,buttons:[...groups.values()].flatMap(group=>group.buttons),get value() {return {...visual()};},
    // A new weather observation repaints the controls without becoming a user edit.
    reflect(input){value=normalize(input);settings.hold?.(value);paint();},
    // The map arrives after the panel is built: it is told the stored choice at once.
    attach(next) {apply=next;apply({...visual()});},
    // Whatever else names the look in words is told when it changes. Returns the way to stop.
    watch(tell){watchers.add(tell);return()=>watchers.delete(tell);},
    // A room that closes no longer follows what other screens choose.
    release(){unwatch();}};
}

// The last row of a screen that shows the weather there is: the observation, or what was chosen here instead. Any choice in
// the rows above goes over to the second, and the first is the way back. `live` says which it is, `follow` is told a press.
export function weatherSource({document,language='ko',live,follow,source='observed',name}){
  const en=language==='en',label=en?'Source':'기상 기준';
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const pick=real=>{if(real!==live()){follow(real);paint();}};
  const buttons=[[true,name],[false,en?'Chosen here':'직접 선택']].map(([real,text])=>el('button',
    {type:'button',role:'radio','data-choice':real?source:'chosen',text,onclick:()=>pick(real),onkeydown:event=>{
      if(!/^Arrow/.test(event.key))return;
      event.preventDefault?.();pick(!real);buttons[real?1:0].focus?.();
    }}));
  const row=el('div',{class:'scene-row scene-row--source','data-scene-row':'source'},el('span',{class:'scene-row-label',text:label}),
    el('div',{class:'scene-choices',role:'radiogroup','aria-label':label},...buttons));
  function paint(){
    const real=live();
    for(const button of buttons){
      const chosen=(button.getAttribute('data-choice')===source)===real;
      button.setAttribute('aria-checked',String(chosen));
      button.setAttribute('tabindex',chosen?'0':'-1');
    }
  }
  return {row,paint};
}

export function observedWeather({document,language='ko',conditions=null,live,follow}){
  const {row,paint}=weatherSource({document,language,live,follow,name:language==='en'?'Observed':'실제 기상'});
  // What is chosen in the rows above is told to the screen after they are drawn: only then is this no longer the observation.
  return {row,paint,settled:paint,conditions,get note(){return live()?'':undefined;}};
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
  // Under the rows, so that these stand where they stand in every other window.
  const note=windHint?el('p',{class:'scene-wind-note',text:windHint}):null;
  if(note)dialog.append(note);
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
  // anchor: the card that opened it. The window then grows from under it, its right edge on the card's; a phone keeps its sheet.
  return {dialog,open(anchor=null){
    // Without one, the card on the page: the window never lies over a panel beside it.
    anchor??=[...document.querySelectorAll?.('.weather-card')??[]].find(card=>card.getClientRects?.().length);
    const box=anchor?.getBoundingClientRect?.(),view=document.defaultView??globalThis;
    if(box?.width&&view.innerWidth>740){dialog.style.top=Math.round(box.bottom+8)+'px';dialog.style.right=Math.max(8,Math.round(view.innerWidth-box.right))+'px';dialog.style.maxHeight='calc(100dvh - '+Math.round(box.bottom+20)+'px)';}
    else if(dialog.style)dialog.style.top=dialog.style.right=dialog.style.maxHeight='';
    if(home){from={parent:lent.parentNode??null,next:lent.nextSibling??null};if(note)dialog.insertBefore(lent,note);else dialog.append(lent);}
    dialog.showModal();
    // The window itself takes focus: a ring on its chosen time of day read as a second mark beside the raised one
    // (2026-12-17). The keyboard goes on from here into the window with Tab.
    dialog.tabIndex=-1;dialog.focus?.({preventScroll:true});
  }};
}
