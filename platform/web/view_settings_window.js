// The one settings window of the application (2026-12-30, the owner: "시뮬레이션 운영 모드 둘다 다른게 많던데, 그런 날씨
// 조정도 다 맞춰주고").
//
// Until then the settings were one long docked window on the operations map, three small ones in a flight room (날씨와
// 시간, 그래픽, 소리), and nowhere to be found while a planned flight ran. Now there is one window with the same four
// groups in the same order, whatever is on screen. A page does not build a window: it says which rows it really has
// (offerViewSettings), and the page in sight is the one whose rows the window shows. Sound and the way the screen moves
// belong to every page and are added here, so that no page can forget them.
//
// The rows are the page's own nodes, not copies: a choice made in the window is the page's choice, and a window that
// lends some of them for a moment (날씨와 시간, scene_look_settings.js) gives them back to their place in the group.
import {buildElement} from './dom_builder.js';
import {motionSetting} from './design_system/motion_setting.js';
import {installMotion} from './design_system/motion.js';
import {iconNode} from './shell/icons.js';
import {readHomeLanguage} from './shell/home_language.js';
import {SoundPanel} from './shell/sound/sound_panel.js';
import {soundSettingsOf} from './shell/sound/sound_settings.js';
import {sliderSetting} from './slider_setting.js';
import {BUILDING_OPACITY,viewSettingsOf} from './view_settings.js';

// [id, Korean, English], in the order they stand in: what the air is doing, how it is drawn, what is heard, and behind
// one fold what is set once and left.
export const SETTINGS_GROUPS=Object.freeze([
  Object.freeze(['environment','환경','Environment']),
  Object.freeze(['graphics','그래픽','Graphics']),
  Object.freeze(['sound','소리','Sound']),
  Object.freeze(['details','세부 설정','More settings']),
]);
const TITLE={ko:'설정',en:'Settings'};
const LAST='details';
const list=value=>(Array.isArray(value)?value:[value]).filter(Boolean);
const languageOf=document=>document?.documentElement?.lang==='en'||readHomeLanguage()==='en'?'en':'ko';

export class ViewSettingsWindow{
  constructor(document=globalThis.document){
    this.document=document;
    this.pages=[];
    this.dialog=null;
  }
  el(tag,props,...children){return buildElement(this.document,tag,props,...children);}
  get isOpen(){return Boolean(this.dialog?.open);}
  // The page in sight: the last one that said it is.
  get page(){return this.pages.at(-1)??null;}

  // `environment`, `graphics` and `details` are the rows of a page, in their order; `sound` which levels it has to turn
  // (all of them, unless it says). `opened` and `closed` are told when its settings are. Returns the page's hold on the
  // window: a page that is only put aside lets the one behind it have it (rest) and takes it back (raise).
  offer({environment=[],graphics=[],details=[],sound,opened,closed}={}){
    const {document}=this,language=languageOf(document);
    const page={opened,closed,titles:new Map(),groups:{}};
    page.root=this.el('div',{class:'view-settings__page'});
    const rows=page.rows={environment:list(environment),graphics:list(graphics),sound:[],details:list(details)};
    page.sound=new SoundPanel({document,settings:soundSettingsOf(document),language,...(sound?{items:sound}:{})});
    rows.sound.push(page.sound.node);
    const window=document.defaultView??globalThis.window;
    if(window?.document){
      page.motion=motionSetting({document,motion:installMotion({window,document})});
      rows.details.push(page.motion.row);
    }
    for(const [id] of SETTINGS_GROUPS){
      const title=this.el(id===LAST?'summary':'h3');
      const group=this.el(id===LAST?'details':'section',{class:'view-settings__group'+(id===LAST?' settings-advanced':''),'data-settings-group':id},title,...rows[id]);
      page.titles.set(id,title);
      page.groups[id]=group;
      page.root.append(group);
    }
    const raise=()=>{
      if(page===this.page)return;
      this.close();
      const at=this.pages.indexOf(page);
      if(at>=0)this.pages.splice(at,1);
      this.pages.push(page);
      this.show();
    };
    const rest=()=>{
      const at=this.pages.indexOf(page);
      if(at<0)return;
      // What stood open belonged to the page that goes.
      if(page===this.page)this.close();
      this.pages.splice(at,1);
      this.show();
    };
    raise();
    return {groups:page.groups,sound:page.sound,raise,rest,release(){rest();page.sound.destroy();}};
  }

  build(){
    const {document}=this;
    this.title=this.el('h2');
    this.closer=this.el('button',{class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn',type:'button',onclick:()=>this.close()},iconNode(document,'close',{size:16}));
    this.body=this.el('div',{class:'view-settings__body'});
    // The frame, the place and the phone's sheet are those of the window 날씨와 시간 (display_settings.css).
    this.dialog=this.el('dialog',{class:'scene-weather view-settings',id:'view-settings'},
      this.el('header',{},iconNode(document,'sliders',{size:18}),this.title,this.closer),this.body);
    this.dialog.addEventListener('click',event=>{
      if(event.target!==this.dialog)return;
      const box=this.dialog.getBoundingClientRect();
      if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)this.close();
    });
    this.dialog.addEventListener('close',()=>this.told?.closed?.());
    document.body?.append(this.dialog);
  }

  // The rows of the page in sight stand in the window, open or not: whoever asks for a row finds it in the document.
  show(){
    if(!this.dialog)this.build();
    const page=this.page;
    if(!page){this.body.replaceChildren();return;}
    if(this.body.children?.[0]!==page.root)this.body.replaceChildren(page.root);
    this.paint();
  }

  // The words in the language of the moment, and no title over a group that has nothing to set here. Rows that another
  // window has borrowed for the moment are still the group's.
  paint(){
    const page=this.page,language=languageOf(this.document),english=language==='en';
    this.title.textContent=TITLE[language];
    this.dialog.setAttribute('aria-label',TITLE[language]);
    this.closer.setAttribute('aria-label',english?'Close':'닫기');
    if(!page)return;
    page.sound.setLanguage(language);
    // The screen's motion may have been chosen on another page.
    page.motion?.paint();
    for(const [id,ko,en] of SETTINGS_GROUPS){
      const title=page.titles.get(id),group=page.groups[id],word=english?en:ko;
      if(title.textContent!==word)title.textContent=word;
      group.hidden=![...page.rows[id],...group.children].some(node=>node!==title&&!node.hidden);
    }
  }

  // `group` is the one that is asked for: it is brought into sight, and opened if it is the folded one.
  open(group){
    const page=this.page;
    if(!page)return null;
    this.show();
    if(!this.dialog.open){
      this.told=page;
      page.opened?.();
      this.dialog.showModal();
      // The window itself takes focus, as every window of settings does: a ring on its first choice read as a mark.
      this.dialog.tabIndex=-1;this.dialog.focus?.({preventScroll:true});
    }
    this.dialog.scrollTop=0;
    const asked=page.groups[group];
    if(asked){
      if(group===LAST)asked.open=true;
      if(asked!==page.root.children[0])asked.scrollIntoView?.({block:'start'});
    }
    return this.dialog;
  }
  close(){if(this.dialog?.open)this.dialog.close();}
}

// The two rows of the city under a flight, the same on every page that has one: whether the 3D buildings stand and how
// strongly they are drawn. Both are the one choice of view_settings.js; `preview` is told a strength while it is dragged.
export function buildingRows({document,view=viewSettingsOf(document),language=languageOf(document),ids={},preview=()=>{}}={}){
  const en=language==='en',word=en?'3D buildings':'3D 건물';
  const shown=buildElement(document,'button',{...(ids.shown?{id:ids.shown}:{}),class:'map-background-toggle',type:'button','aria-label':en?'Show 3D buildings':'3D 건물 표시',
    onclick:()=>view.set({buildings:{shown:!view.value.buildings.shown}})},
    buildElement(document,'span',{text:word}),buildElement(document,'i',{'aria-hidden':'true'}));
  const {min,max,step,start}=BUILDING_OPACITY;
  const opacity=sliderSetting({document,id:ids.opacity,label:en?'Opacity':'건물 진하기',
    description:en?'Lower shows more of the ground through the buildings':'낮출수록 건물 뒤 지도가 더 비침',min,max,step,fallback:start,ready:true,
    format:value=>Math.round(value*100)+'%',
    apply:(value,{live})=>{if(live)preview(value);else view.set({buildings:{opacity:value}});return true;}});
  const paint=()=>{
    const {buildings}=view.value;
    shown.setAttribute('aria-pressed',String(buildings.shown));
    opacity.setValue(buildings.opacity);
    // Nothing to weaken while no building stands.
    opacity.input.disabled=!buildings.shown;
    opacity.row.setAttribute('data-idle',String(!buildings.shown));
  };
  paint();
  const release=view.watch((_value,changed)=>{if(changed.includes('buildings'))paint();});
  return {rows:[shown,opacity.row],shown,opacity,release};
}

// The window of a document, whoever asks.
const windows=new WeakMap();
export function viewSettingsWindow(document=globalThis.document){
  let view=windows.get(document);
  if(!view)windows.set(document,view=new ViewSettingsWindow(document));
  return view;
}
// A page says what it has to set. It holds the window until it lets go (release), and comes back to it with raise.
export const offerViewSettings=(document,rows)=>viewSettingsWindow(document).offer(rows);
// Opens the settings of the page in sight, at the group that was asked for: environment, graphics, sound or details.
export const openViewSettings=(group,{document=globalThis.document}={})=>viewSettingsWindow(document).open(group);
