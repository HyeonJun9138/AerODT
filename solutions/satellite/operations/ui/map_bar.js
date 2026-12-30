// The satellite map in the one frame (2026-12-30, docs/adr/20261230_gui_v3.md): its bar, and one panel with what is
// drawn, what is received and the models. What the three hold is what they held in windows of their own
// (satellite_map_tools.js, workspace.js); nothing of the reception changes here.
import {PHONE,sidePanel} from '../../../../platform/web/design_system/parts.js';
import {moreRows,stageTools} from '../../../../platform/web/shell/stage_tools.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';

const TABS=[['display','표시','Display'],['live','수신','Reception'],['library','모델','Models']];

export class SatelliteMapBar{
  // frame: topbar.frame('satellite'). menu: the display menu with its two groups inside. workspace: SatelliteWorkspace.
  constructor({document,frame,menu,workspace}){
    Object.assign(this,{document,frame,menu,workspace,tab:'display'});
    this.t=(ko,en)=>readHomeLanguage()==='en'?en:ko;
    // A telephone's bar has room for the name; the time of the map is in 수신.
    this.narrow=document.defaultView?.matchMedia?.(PHONE);this.fitClock=()=>frame.clock?.(!this.narrow?.matches);
    this.narrow?.addEventListener?.('change',this.fitClock);this.fitClock();
    this.panel=sidePanel(document,frame.stage,{id:'satellite-map',title:this.t('위성 지도','Satellite map'),open:false,
      tabs:TABS.map(([id,ko,en])=>({id,label:this.t(ko,en)})),value:this.tab,onTab:id=>this.show(id),onToggle:()=>this.paint()});
    // The menu's own sheet lies in the panel: its home is kept, to be given back.
    this.home={parent:menu.root.parentNode,next:menu.root.nextSibling,hidden:menu.root.hidden};
    this.show(this.tab);this.paint();
  }
  show(id){
    this.tab=id;
    for(const [kind] of TABS)if(kind!=='display'&&kind!==id)this.workspace.leave(kind);
    if(id==='display'){this.menu.root.hidden=false;this.panel.body.replaceChildren(this.menu.root);return;}
    const body=this.document.createElement('section');body.className='sat-ws';
    this.panel.body.replaceChildren(body);this.workspace.place(id,body);
  }
  paint(){
    const {t}=this,press=id=>()=>this.document.getElementById(id)?.click(),flat=()=>this.document.getElementById('scene-mode')?.getAttribute('aria-pressed')==='true';
    this.frame.bar.set({tools:stageTools({say:t,view:{menu:()=>[{icon:'focus',label:t('전체 보기','Show all'),press:press('reset')},
        {icon:'top_view',label:t('수직','Straight down'),disabled:flat(),press:press('top')},{icon:'up',label:t('북쪽 위','North up'),disabled:flat(),press:press('north')},
        {icon:flat()?'globe':'map',label:flat()?t('3D 지도','3D map'):t('2D 지도','2D map'),press:press('scene-mode')}]},
        panel:{label:t('위성 지도','Satellite map'),pressed:Boolean(this.panel?.isOpen),press:()=>this.panel.toggle()}}),
      menu:()=>moreRows({say:t,document:this.document})});
  }
  destroy(){
    this.narrow?.removeEventListener?.('change',this.fitClock);
    for(const [kind] of TABS)this.workspace.leave(kind);
    this.menu.root.hidden=this.home.hidden;this.home.parent?.insertBefore(this.menu.root,this.home.next);
    this.panel.destroy();this.frame.release?.();
  }
}
