// The satellite map's one visualization tool, the way the UAM operations map has one
// (2026-11-19 user request): the 위성 chip at the top left becomes "시각화", and its
// panel holds what is drawn (위성: names, 3D models) and how the Earth and the sky are
// drawn (장면: the sun, clouds, city lights, place names, the stars). The scene part is
// space_view.js, the same controls every satellite page opens from its own 시각화 button,
// and the choice is the one kept for all of them (aerodt.space.view.v1).
//
// `menu` is the page's satellite display menu ({button, root, layers, open()}); its rows
// and their saved state stay its own. Made when the satellite domain is entered; the
// chip, the menu and the settings come back as they were on destroy().
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {SpaceViewControls,spaceViewStore,ensureSpaceViewStyle} from './space_view.js';

// One name for every map's tool, UAM's included (2026-11-19 user request).
export const SATELLITE_TOOL_LABEL='시각화';
export const SATELLITE_TOOL_GROUPS=Object.freeze([['satellites','위성'],['scene','장면']]);

export class SatelliteMapTools{
  constructor({document,menu,globe,placeNames=null,store=spaceViewStore()}){
    ensureSpaceViewStyle(document);
    Object.assign(this,{document,menu,globe,store});this.destroyed=false;
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.buttonContent=[...(menu.button.childNodes??menu.button.children??[])];
    this.buttonLabel=menu.button.getAttribute('aria-label');this.buttonTitle=menu.button.getAttribute('title');
    this.menuLabel=menu.root.getAttribute('aria-label');
    // The scene group: the shared controls, and the map's own look following them.
    this.scene=el('div',{class:'space-tools-scene',id:'satellite-scene-layers'});
    this.controls=new SpaceViewControls({document,host:this.scene,store,clock:'지금',placeNames,
      currentSun:()=>globe.spaceScene?.subsolar?.()??null,viewCenter:()=>globe.spaceScene?.viewCenter?.()??null});
    this.unsubscribe=store.subscribe(view=>{globe.spaceScene?.setView(view);globe.viewer?.scene?.requestRender?.();});
    this.closeButton=el('button',{type:'button','aria-label':`${SATELLITE_TOOL_LABEL} 닫기`,title:'닫기',
      onclick:()=>{menu.open(false);menu.button.focus?.();}},iconNode(document,'close',{size:17}));
    this.heading=el('div',{class:'space-tools-heading'},el('h2',{text:SATELLITE_TOOL_LABEL}),this.closeButton);
    // The two groups are one switch, drawn as every two-way switch is (.adt-seg).
    this.groups=el('div',{class:'adt-seg space-tools-groups',role:'group','aria-label':'표시 항목'});
    const panels={satellites:menu.layers,scene:this.scene};
    this.choices=SATELLITE_TOOL_GROUPS.map(([id,label])=>{
      const panel=panels[id];
      const button=el('button',{type:'button',text:label,'data-group':id,'aria-controls':panel.id,onclick:()=>this.show(id)});
      this.groups.append(button);
      return {id,button,panel};
    });
    menu.button.replaceChildren(...[iconNode(document,'layers',{size:21,className:'icon'}),el('span',{text:SATELLITE_TOOL_LABEL}),
      iconNode(document,'down',{size:15,className:'space-tools-chevron'})].filter(Boolean));
    menu.button.setAttribute('aria-label',SATELLITE_TOOL_LABEL);menu.button.setAttribute('title',SATELLITE_TOOL_LABEL);
    menu.root.setAttribute('aria-label',SATELLITE_TOOL_LABEL);menu.root.classList?.add('space-tools-menu');
    menu.root.prepend(this.heading,this.groups);menu.root.append(this.scene);
    // What the menu would say in a line of small print under its switches is said on them, on hover (DESIGN.md 글),
    // as UAM's 시각화 says nothing more.
    this.note=menu.layers.querySelector?.('p')??null;this.titled=[];this.hidNote=false;
    if(this.note&&!this.note.hidden){
      for(const row of menu.rows?.values?.()??[])if(!row.getAttribute('title')){row.setAttribute('title',this.note.textContent);this.titled.push(row);}
      this.note.hidden=true;this.hidNote=true;
    }
    this.show('satellites');
  }
  // One group at a time, as the tabs say.
  show(id){
    this.group=id;
    for(const choice of this.choices){
      const chosen=choice.id===id;
      choice.button.setAttribute('aria-pressed',String(chosen));choice.panel.hidden=!chosen;
    }
  }
  destroy(){
    if(this.destroyed)return;
    this.destroyed=true;
    const {menu}=this;
    this.unsubscribe();this.controls.destroy();
    this.heading.remove();this.groups.remove();this.scene.remove();
    menu.button.replaceChildren(...this.buttonContent);
    if(this.buttonLabel===null)menu.button.removeAttribute('aria-label');else menu.button.setAttribute('aria-label',this.buttonLabel);
    if(this.buttonTitle===null)menu.button.removeAttribute('title');else menu.button.setAttribute('title',this.buttonTitle);
    if(this.menuLabel!==null)menu.root.setAttribute('aria-label',this.menuLabel);
    menu.root.classList?.remove('space-tools-menu');
    for(const row of this.titled)row.removeAttribute('title');
    if(this.hidNote)this.note.hidden=false;
    menu.layers.hidden=false;
  }
}
