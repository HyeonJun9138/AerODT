// MUMT · 임무 수행's 시각화 tool, at the top left where every AeroDT map keeps it (one name for all
// of them, 2026-11-19 user request): what is drawn (표시) and how the sky, the light and the air
// are drawn (장면). The scene choice is the shared one (scene_look_settings.js): the same look as
// the UAM map, kept in this browser and never sent anywhere. Beside the tool, a round button
// brings the whole plan back into view.
import {iconNode} from '../../../shell/icons.js';
import {sceneLookSetting} from '../../../scene_look_settings.js';

const DISPLAY_STYLE=new URL('../../../display_settings.css',import.meta.url).href;
// What can be shown or hidden, in the order the panel lists it.
export const MAP_LAYERS=Object.freeze([
  ['routes','경로'],['trails','항적'],['missions','임무 구역'],['reference','인수, 인계, 복귀'],
  ['footprints','카메라 범위'],['targets','표적'],['labels','이름'],
]);
export const PLAN_LAYER_KINDS=Object.freeze({routes:['route'],missions:['mission_line','mission_area'],reference:['takeover','handover','rtb']});
// The camera's own switch, listed after a page's layers: whether the view moves by itself (the
// pages' director, 2026-11-20 user request).
export const CAMERA_SWITCH=Object.freeze(['camera','자동 시점']);

function ensureDisplayStyle(document){
  if([...document.querySelectorAll('link[rel="stylesheet"]')].some(link=>String(link.href).includes('display_settings.css')))return;
  const link=document.createElement('link');link.rel='stylesheet';link.href=DISPLAY_STYLE;document.head.append(link);
}
// Which plan features stay drawn, given the layers that are on.
export function shownPlanFeatures(features,layers){
  const hidden=new Set(Object.entries(PLAN_LAYER_KINDS).filter(([key])=>!layers[key]).flatMap(([,kinds])=>kinds));
  return features.filter(feature=>!hidden.has(feature.kind));
}

export class MumtMapTools{
  // `look` is {choices, normalize, defaults} from the scene module; `onLayers(layers)` and
  // `onLook(look)` are told every change, `onRecenter()` the round button. `layers` is the page's
  // own list of [key, label] (FighterSim draws different things).
  constructor({document,host,look,layers=MAP_LAYERS,onLayers=()=>{},onLook=()=>{},onRecenter=()=>{}}){
    Object.assign(this,{document,host,onLayers,onRecenter});
    ensureDisplayStyle(document);
    this.layers=Object.fromEntries(layers.map(([key])=>[key,true]));
    const h=(tag,attributes={},...children)=>{
      const node=document.createElement(tag);
      for(const [key,value] of Object.entries(attributes)){
        if(value===undefined||value===null||value===false)continue;
        if(key==='text')node.textContent=value;else if(key==='class')node.className=value;
        else if(key.startsWith('on'))node[key]=value;else node.setAttribute(key,value===true?'':String(value));
      }
      node.append(...children.filter(Boolean));
      return node;
    };
    this.button=h('button',{type:'button',class:'mx-tools__button mx-glass','aria-expanded':'false','aria-haspopup':'dialog',
      onclick:()=>this.open(this.panel.hidden)},iconNode(document,'layers',{size:18}),h('span',{text:'시각화'}),
      h('span',{class:'mx-tools__chevron','aria-hidden':'true'}));
    this.recenter=h('button',{type:'button',class:'mx-tools__recenter mx-glass','aria-label':'임무 전체가 보이게',title:'임무 전체가 보이게',
      onclick:()=>this.onRecenter()},iconNode(document,'fit',{size:17}));
    this.switches=new Map();
    const display=h('div',{class:'mx-tools__group',role:'group','aria-label':'표시'},...layers.map(([key,label])=>{
      const toggle=h('button',{type:'button',role:'switch','aria-checked':'true',class:'mx-switch',onclick:()=>this.toggle(key)},
        h('span',{class:'mx-switch__label',text:label}),h('span',{class:'mx-switch__track','aria-hidden':'true'}));
      this.switches.set(key,toggle);
      return toggle;
    }));
    this.scene=sceneLookSetting({document,choices:look.choices,normalize:look.normalize,defaults:look.defaults,apply:onLook});
    const scenePanel=h('div',{class:'mx-tools__group mx-tools__scene',hidden:true},this.scene.row);
    this.tabs=[['display','표시',display],['scene','장면',scenePanel]].map(([id,label,panel])=>({id,panel,
      button:h('button',{type:'button',role:'tab',text:label,onclick:()=>this.show(id)})}));
    this.panel=h('div',{class:'mx-tools__panel mx-glass',role:'dialog','aria-label':'시각화',hidden:true},
      h('div',{class:'mx-tools__head'},h('span',{class:'mx-tools__title',text:'시각화'}),
        h('button',{type:'button',class:'mx-tools__close','aria-label':'시각화 닫기',title:'닫기',onclick:()=>{this.open(false);this.button.focus?.();}},
          iconNode(document,'close',{size:16}))),
      h('div',{class:'mx-tools__tabs',role:'tablist'},...this.tabs.map(tab=>tab.button)),display,scenePanel);
    this.root=h('div',{class:'mx-tools'},this.button,this.recenter,this.panel);
    host.append(this.root);
    this.show('display');
  }
  // The look the map should start with: the stored choice.
  get look(){return this.scene.value;}
  attach(apply){this.scene.attach(apply);}
  show(id){for(const tab of this.tabs){const on=tab.id===id;tab.button.setAttribute('aria-selected',String(on));tab.panel.hidden=!on;}}
  open(open){this.panel.hidden=!open;this.button.setAttribute('aria-expanded',String(open));}
  get isOpen(){return !this.panel.hidden;}
  toggle(key){
    this.layers={...this.layers,[key]:!this.layers[key]};
    this.switches.get(key).setAttribute('aria-checked',String(this.layers[key]));
    this.onLayers({...this.layers});
  }
  destroy(){this.root.remove();}
}
