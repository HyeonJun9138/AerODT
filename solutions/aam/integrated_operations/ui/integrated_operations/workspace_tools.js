import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';

export const OPERATIONS_TOOLS=[
  ['environment','운용 환경'],['simulation','시뮬레이션 설정'],['stakeholders','이해관계자'],
  ['analysis','운항 결과'],['library','라이브러리'],
];

// The group of 시각화 that is not on show (운항 요소 or 배경 지도) carries this attribute of the tool's own.
// It is not `hidden`: the page writes `hidden` on every [data-domain-only] node whenever a domain is entered
// (app.js activateDomain), 배경 지도 among them, which stood it back up under 운항 요소 (2026-11-23).
export const GROUP_OFF='data-map-tools-off';
// Focus the page moves to 시각화 by itself (once the map has opened) draws no ring unless the keyboard is in use.
export const QUIET_FOCUS='data-map-tools-quiet';

// Reuse the globe's actual switches, including their browser preferences and handlers.
export class OperationsMapTools {
  constructor({document,menu,aircraftMenu,baseLayers,prediction}){
    Object.assign(this,{document,menu,aircraftMenu,baseLayers,prediction});
    this.settings=baseLayers.parentElement;
    this.buttonContent=[...menu.button.children];
    this.buttonLabel=menu.button.getAttribute('aria-label');
    this.menuLabel=menu.root.getAttribute('aria-label');
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.trigger=[iconNode(document,'layers',{size:21,className:'icon'}),el('span',{text:'시각화'}),
      iconNode(document,'down',{size:15,className:'map-tools-chevron'})];
    this.heading=el('div',{class:'map-tools-heading'},el('h2',{text:'시각화'}),
      el('button',{type:'button','aria-label':'시각화 닫기',title:'닫기',onclick:()=>{
        menu.open(false);menu.button.focus();
      }},iconNode(document,'close',{size:17})));
    // The two groups are one switch, drawn as every two-way switch is (.adt-seg), as on the satellite map.
    this.groups=el('div',{class:'adt-seg map-tools-groups',role:'group','aria-label':'표시 항목'});
    this.choices=[['운항 요소',menu.layers],['배경 지도',baseLayers]].map(([label,panel])=>{
      const button=el('button',{type:'button',text:label,'aria-controls':panel.id,onclick:()=>this.show(panel)});
      this.groups.append(button);
      return {button,panel};
    });
    // Keyboard or pointer, whichever was used last, decides whether focus the page moves here is drawn.
    this.keyboard=false;
    this.onKey=event=>{if(event?.altKey||event?.ctrlKey||event?.metaKey)return;this.keyboard=true;menu.button.removeAttribute(QUIET_FOCUS);};
    this.onPointer=()=>{this.keyboard=false;};
    this.onFocus=()=>{if(!this.keyboard)menu.button.setAttribute(QUIET_FOCUS,'');};
    this.onBlur=()=>menu.button.removeAttribute(QUIET_FOCUS);
    document.addEventListener?.('keydown',this.onKey,true);document.addEventListener?.('pointerdown',this.onPointer,true);
  }
  get active(){return this.document.body.dataset.workspaceMode==='operations';}
  show(selected){
    for(const {button,panel} of this.choices){
      const chosen=panel===selected;
      button.setAttribute('aria-pressed',String(chosen));
      if(chosen)panel.removeAttribute(GROUP_OFF);else panel.setAttribute(GROUP_OFF,'');
    }
  }
  setActive(active){
    if(active===this.active)return;
    const {document,menu,aircraftMenu,baseLayers,prediction}=this;
    menu.open(false);aircraftMenu.open(false);
    if(active){
      document.body.dataset.workspaceMode='operations';
      menu.button.replaceChildren(...this.trigger);
      menu.button.setAttribute('aria-label','시각화');menu.button.title='시각화';
      menu.root.setAttribute('aria-label','시각화');
      menu.root.prepend(this.heading,this.groups);menu.root.append(baseLayers);
      this.show(menu.layers);
      menu.button.addEventListener?.('focus',this.onFocus);menu.button.addEventListener?.('blur',this.onBlur);
    }else{
      delete document.body.dataset.workspaceMode;
      menu.button.removeEventListener?.('focus',this.onFocus);menu.button.removeEventListener?.('blur',this.onBlur);
      menu.button.removeAttribute(QUIET_FOCUS);
      this.heading.remove();this.groups.remove();
      for(const {panel} of this.choices)panel.removeAttribute(GROUP_OFF);
      menu.button.replaceChildren(...this.buttonContent);
      menu.button.setAttribute('aria-label',this.buttonLabel);menu.button.removeAttribute('title');
      menu.root.setAttribute('aria-label',this.menuLabel);
      this.settings.prepend(baseLayers);
    }
    prediction.hidden=active;
    aircraftMenu.button.hidden=active||document.body.dataset.domain!=='uam';
  }
  destroy(){
    this.setActive(false);
    this.document.removeEventListener?.('keydown',this.onKey,true);this.document.removeEventListener?.('pointerdown',this.onPointer,true);
  }
}
