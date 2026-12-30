// Step 2 of 기체 설계: the flight model of the drawn aircraft. The lattice looks at the shape by itself; until it has answered,
// and where it cannot, the quick estimate stands. The choice over the graphs only says what is looked at: which model flies
// is the server's matter (solutions/aam/aircraft_analysis/aerodynamics.py).
import {request} from '../../aircraft_analysis/ui/studio.js';
import {warnings} from '../../aircraft_analysis/ui/instruments.js';
import {button,empty} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {StepPage} from './step_page.js';
import {fill,same} from './design_steps.js';
import {sections} from './model_sections.js';
import {graph} from './model_graphs.js';

let lastSection='lift';  // the step opens where it was left

// `request`, but in words of the program when the server does not answer: the browser's own are English and say little.
export async function ask(t,...asked){
  try{return await request(...asked);}
  catch(error){throw error instanceof TypeError?Error(t('서버 연결 확인 필요','Check the server connection')):error;}
}

export class ModelPage extends StepPage{
  constructor(host,desk){
    super(host,desk);
    const {document,t}=desk;
    this.side='avl';this.section=lastSection;this.graphs=[];
    this.pane=this.el('div',{class:'am-graphs'});host.append(this.pane);
    this.again=button(document,{label:t('다시 해석','Solve again'),icon:'redo',size:'s',press:()=>void this.solve()});
    desk.signal?.addEventListener('abort',()=>this.destroy(),{once:true});
  }
  get title(){return this.t('비행 모델','Flight model');}
  get tools(){return this.answer?.model.reason==='failed'?[this.again]:[];}
  get both(){return this.answer?.model.source==='avl';}
  get choice(){
    const {t}=this;
    if(!this.both&&!this.solving)return null;
    const busy=this.solving?t('정밀 해석 중','Solving'):null;
    return {label:t('해석 방법','Method'),value:this.both?this.side:'formula',items:[{id:'avl',label:busy??t('정밀 해석','Lattice'),disabled:!this.both,reason:busy},{id:'formula',label:t('간이 계산','Quick estimate')}],
      onChange:side=>{this.side=side;this.paint();}};
  }
  show(){
    this.visible=true;
    const now={...this.desk.design,name:'',elevation:this.desk.options.elevation,temp:this.desk.options.temp};
    if(this.answer&&same(this.drawn,now)){this.paint();return;}
    this.drawn=now;void this.solve();
  }

  // Another aircraft, or this one drawn anew: the estimate first, then what the lattice says of it.
  async solve(){
    this.running?.abort();
    const running=this.running=new AbortController(),{signal}=running,{t,desk}=this;
    this.design={...desk.design};this.side='avl';this.problem=null;
    const body={design:this.design,options:{elevation:desk.options.elevation,temp:desk.options.temp}};
    this.solving=true;this.paint();
    try{
      const quick=await ask(t,'examine',body,signal);
      if(signal.aborted)return;
      const known=quick.model.source==='avl'||quick.model.reason;
      this.take(quick,!known);
      if(known)return;
      let found=null;
      try{found=await ask(t,'model',body,signal);}
      catch(error){if(signal.aborted)return;found={...quick,model:{...quick.model,reason:'failed'}};}
      if(!signal.aborted)this.take(found);
    }catch(error){
      if(signal.aborted)return;
      this.solving=false;this.answer=null;this.problem=error.message;this.drawn=null;this.paint();
    }
  }
  take(answer,solving=false){
    this.solving=solving;this.answer=answer;
    if(!solving&&answer.model.reason!=='failed')this.desk.modelled();
    this.paint();
  }

  paint(){
    if(this.stopped)return;
    if(this.visible){
      if(this.answer)this.draw();
      else if(this.problem){this.clear();this.drawing=null;fill(this.body,[]);this.pane.replaceChildren(empty(this.desk.document,this.problem,{label:this.t('다시 시도','Try again'),press:()=>void this.solve()}));}
    }
    super.paint();
  }
  // The sections stand one under the other in the panel, the chosen one open with its values; its graphs fill the stage.
  draw(){
    const {t,desk}=this,{document}=desk,side=this.both?this.side:'formula';
    const list=sections(this.answer,this.design,side,t),now=list.find(section=>section.key===this.section)??list[0];
    const key=[side,now.key].join('/');
    if(this.drawing===key&&this.answered===this.answer)return;
    this.drawing=key;this.answered=this.answer;
    const said=warnings(t);
    fill(this.body,list.map(section=>{
      const open=section===now,head=this.el('button',{type:'button',class:'fd-part','data-section':section.key,'aria-expanded':String(open),'data-caution':section.caution?'':null,title:section.caution?said[section.caution]:null},
        iconNode(document,section.icon,{size:18,className:'adt-icon'}),this.el('b',{text:section.name}),this.el('span',{text:section.figure}));
      head.onclick=()=>{this.section=lastSection=section.key;this.paint();this.body.querySelector(`[data-section="${section.key}"]`)?.focus({preventScroll:true});};
      const table=open?this.el('div',{class:'fd-values'},...section.rows.map(row=>this.el('div',{class:'adt-line','data-caution':row.caution?'':null,title:row.caution?said[row.caution]:null},
        this.el('span',{text:row.name}),this.el('b',{text:row.value},row.unit?this.el('small',{text:row.unit}):null)))):null;
      return this.el('section',{class:'fd-partition'},head,table);
    }));
    this.clear();
    const link={graphs:new Set()};
    this.pane.dataset.count=now.graphs.length;this.pane.toggleAttribute('data-single',!this.both);
    this.graphs=now.graphs.map(spec=>graph(document,spec,t,spec.link?link:null));
    this.pane.replaceChildren(...this.graphs.map(item=>item.node));
  }
  clear(){for(const item of this.graphs)item.stop();this.graphs=[];}
  destroy(){
    if(this.stopped)return;
    this.stopped=true;this.running?.abort();this.clear();this.pane.remove();
  }
}
