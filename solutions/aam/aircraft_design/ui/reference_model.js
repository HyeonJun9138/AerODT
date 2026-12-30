// Step 2 of 기체 설계 for the reference aircraft: its aerodynamic tables and the data of its parts. The parts stand one under
// the other in the panel, the chosen one open with its values; its curves fill the stage. Every value can be typed; one that
// differs from the program's own has the way back beside it.
import {coefficientFamilies,curveAxes,symbolParts} from '../../aircraft_analysis/ui/vehicle_vdt/model_studio.js';
import {coefficientPlot} from '../../aircraft_analysis/ui/vehicle_vdt/coefficient_plot.js';
import {button,number,picker,segmented,slider} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {codeName} from '../../../../platform/web/shell/interior_language.js';
import {graph} from './model_graphs.js';
import {StepPage} from './step_page.js';
import {fill} from './design_steps.js';
import {picture} from './aircraft_menu.js';

const NAMES={CL:['양력','Lift'],CD:['항력','Drag'],CS:['측력','Side force'],Cl:['롤 모멘트','Roll moment'],Cm:['피치 모멘트','Pitch moment'],Cn:['요 모멘트','Yaw moment'],
  C_THRUST:['추력 계수','Thrust coefficient'],C_POWER:['동력 계수','Power coefficient'],V_oc:['개방회로 전압','Open-circuit voltage']};
const RATES={p:['롤 각속도','roll rate'],q:['피치 각속도','pitch rate'],r:['요 각속도','yaw rate']};
const SURFACES={ail:['에일러론','Aileron'],lrv:['왼쪽 V꼬리','Left V-tail'],rrv:['오른쪽 V꼬리','Right V-tail']};
const FAMILIES={static:['정적 계수','Static'],surface:['조종면','Surfaces'],rate:['동안정','Damping']};
const FIELDS={mass:'Empty mass',area:'Wing area',kv:'Speed constant',kt:'Torque constant',winding_r:'Winding resistance',peak_current:'Peak current',inverter_current:'Inverter current limit',
  inverter_voltage:'Inverter voltage limit',inverter_r:'Inverter resistance',prop_ixx:'Rotor inertia',soc:'Initial charge',capacity:'Cell capacity',cell_r:'Cell resistance',cutoff:'Cell cut-off voltage'};
const SENSORS={'SensorGPS.xml':['GPS','위치, 고도, 지상 속도','Position, height, ground speed'],'SensorIMU.xml':['IMU','가속도, 각속도, 자기장','Acceleration, rates, magnetic field'],
  'SensorBaro.xml':['기압계','정압, 동압, 기압고도, 온도','Pressure, height, temperature']};
const TABLES={propeller:['C_THRUST','C_POWER'],battery:['V_oc']};
const tidy=value=>Number(value.toPrecision(12));
const short=value=>Number(value.toPrecision(5)).toLocaleString('ko-KR',{maximumFractionDigits:6});
const nearest=ticks=>ticks.reduce((best,value,i)=>Math.abs(value)<Math.abs(ticks[best])?i:best,0);

export class ReferenceModel extends StepPage{
  constructor(host,desk,twin){
    super(host,desk);
    Object.assign(this,{twin,section:'aero',family:'static',surface:'ail',curves:{},columns:{},rows:{},graphs:[]});
    this.pane=this.el('div',{class:'am-graphs fd-coefs','data-single':''});host.append(this.pane);
  }
  get title(){return this.t('비행 모델','Flight model');}
  get models(){return this.twin.models;}
  get choice(){
    if(this.section!=='aero'||!this.models.data)return null;
    const {t}=this;
    return {label:t('계수 종류','Kind of coefficient'),value:this.family,items:Object.entries(FAMILIES).map(([id,[ko,en]])=>({id,label:t(ko,en)})),onChange:id=>{this.family=id;this.paint();}};
  }
  paint(){
    if(this.visible&&this.models.data){this.draw();this.drawStage();}
    super.paint();
  }
  // ---- the panel
  sections(){
    const {t,models}=this,{fields}=models.base,{values}=models.setup,at=key=>values[key]??fields[key]?.value,look=models.catalog.models.find(item=>item.id===models.model);
    return [['aero','chart',t('공력','Aerodynamics'),this.tableName()],['airframe','cube',t('질량 특성','Mass'),short(at('mass'))+' kg'],
      ['motor','motor',t('모터와 인버터','Motor and inverter'),short(at('peak_current'))+' A'],['propeller','rotor',t('프로펠러','Propeller'),look?.rotor_diameter_m?short(look.rotor_diameter_m)+' m':''],
      ['battery','battery',t('배터리','Battery'),short(at('soc')*100)+' %'],models.base.sensors.length?['sensors','network',t('센서','Sensors'),t(models.base.sensors.length+'종',String(models.base.sensors.length))]:null].filter(Boolean);
  }
  tableName(){
    const {models,t}=this,{setup}=models;
    if(setup.aerodb)return models.db.name.replace(/\.(xml|json)$/i,'');
    return setup.aero===models.model?t('기본 공력표','Standard table'):this.donor(setup.aero);
  }
  donor(id){return id.startsWith('kp2c')?'KP-2C':id.startsWith('kp2a')?'KP-2A':id;}
  // What is typed goes back into the set-up: the program's own value takes the change away again.
  value({label,unit='',now,own,min,max,step='any',change}){
    const {t,desk}=this,part=number(desk.document,{label,unit,value:now,min,max,step,onChange:next=>{
      if(!(next>=min&&next<=max)){part.input.value=String(now);desk.say(label+' '+t('입력 범위','range')+' '+short(min)+' ~ '+short(max),true);return;}
      change(next);
    }});
    if(now!==own){
      part.root.dataset.changed='';
      const back=button(desk.document,{icon:'undo',iconOnly:true,size:'s',label:t('기본값 ','Standard ')+short(own),press:()=>change(own)});
      part.root.insertBefore(back,part.root.lastChild);
    }
    return part.root;
  }
  field(key,field){
    const {t,models}=this,scale=key==='soc'?100:1,unit=key==='soc'?'%':field.unit;
    return this.value({label:t(key==='area'?'주익 면적':field.label,FIELDS[key]??field.label),unit,now:tidy((models.setup.values[key]??field.value)*scale),own:tidy(field.value*scale),min:tidy(field.min*scale),max:tidy(field.max*scale),
      change:next=>{const value=next/scale;if(value===field.value)delete models.setup.values[key];else models.setup.values[key]=value;models.changed();}});
  }
  sample(key,cell,own,label){
    const {models}=this;
    return this.value({label,unit:key==='V_oc'?'V':'',now:models.setup.edits[key]?.[cell]??own,own,min:-10000,max:10000,change:next=>{
      const edits=models.setup.edits[key]??={};
      if(next===own)delete edits[cell];else edits[cell]=next;
      if(!Object.keys(edits).length)delete models.setup.edits[key];
      models.changed();
    }});
  }
  symbol(key){const [letter,index]=symbolParts(key);return letter+index;}
  named(key){const name=NAMES[key]??NAMES[key.split('_')[0]];return name?this.t(...name):this.symbol(key);}
  // The tables of the open section, the chosen one first.
  get keys(){
    const {models}=this;
    if(this.section!=='aero')return TABLES[this.section]?.filter(key=>models.base.equipment[key])??[];
    const all=coefficientFamilies(models.db.coefficients)[this.family];
    return this.family==='surface'?all.filter(key=>key.endsWith('_'+this.surface)):all;
  }
  grid(key){return this.models.db.coefficients[key]??this.models.base.equipment[key];}
  place(){return this.section+(this.section==='aero'?'/'+this.family+(this.family==='surface'?'/'+this.surface:''):'');}
  get curve(){const {keys}=this,kept=this.curves[this.place()];return keys.includes(kept)?kept:keys[0];}
  spot(key){
    const grid=this.grid(key);
    return {row:this.rows[key]??=key==='V_oc'?grid.rows.length>>1:nearest(grid.rows),column:Math.min(this.columns[this.section]??=nearest(grid.columns),Math.max(0,grid.columns.length-1))};
  }
  curveRows(){
    const {t,desk}=this,{document}=desk,key=this.curve,grid=this.grid(key),{row,column}=this.spot(key),axes=curveAxes(this.section,key,grid);
    const rows=[];
    if(this.keys.length>1)rows.push(picker(document,{label:t('계수','Coefficient'),value:key,options:this.keys.map(id=>({value:id,label:this.symbol(id)+' '+this.named(id)})),onChange:id=>{this.curves[this.place()]=id;this.paint();}}).root);
    if(grid.columns.length>1)rows.push(this.steps(this.section==='aero'?t('옆미끄럼각 β','Sideslip β'):t('블레이드 피치','Blade pitch'),grid.columns,'°',column,i=>{this.columns[this.section]=i;}));
    const mark=axes.xMark==='충전율'?t('충전율','Charge'):axes.xMark==='α'?t('받음각 α','Angle of attack α'):axes.xMark==='δ'?t('조종면 변위 δ','Deflection δ'):t('전진비 J','Advance ratio J');
    rows.push(this.steps(mark,grid.rows,axes.xUnit,row,i=>{this.rows[key]=i;}));
    rows.push(this.sample(key,row+','+column,grid.values[row][column],key==='V_oc'?t('셀 전압','Cell voltage'):t('계수값','Value')));
    return rows;
  }
  steps(label,ticks,unit,at,choose){
    const part=slider(this.desk.document,{label,min:0,max:ticks.length-1,step:1,value:at,format:i=>short(ticks[Math.round(i)])+unit,onInput:i=>{choose(i);this.follow();},onChange:i=>{choose(i);this.paint();}});
    return part.root;
  }
  draw(){
    const {t,desk,models}=this,{document}=desk,{base,setup}=models;
    const own=this.body.contains(document.activeElement)?codeName(document.activeElement):null;
    fill(this.body,this.sections().map(([id,icon,name,figure])=>{
      const open=id===this.section,head=this.el('button',{type:'button',class:'fd-part','data-section':id,'aria-expanded':String(open)},iconNode(document,icon,{size:18,className:'adt-icon'}),this.el('b',{text:name}),this.el('span',{text:figure}));
      head.onclick=()=>{this.section=id;this.paint();this.body.querySelector(`[data-section="${id}"]`)?.focus({preventScroll:true});};
      return this.el('section',{class:'fd-partition'},head,open?this.el('div',{class:'fd-values fd-fields'},...this.rowsOf(id)):null);
    }));
    if(own)[...this.body.querySelectorAll('[aria-label]')].find(node=>codeName(node)===own)?.focus({preventScroll:true});
  }
  rowsOf(id){
    const {t,desk,models}=this,{document}=desk,{base,setup}=models;
    if(id==='sensors')return base.sensors.map(file=>{const [name,ko,en]=SENSORS[file.split('/').at(-1)]??[file.split('/').at(-1).replace(/\.xml$/,''),'',''];return this.el('div',{class:'adt-line'},this.el('b',{text:name}),this.el('span',{text:t(ko,en)}));});
    if(id==='aero'){
      const options=models.catalog.models.map(item=>({value:item.id,label:this.donor(item.id)+' '+t('기본 공력표','standard table')}));
      if(setup.aerodb)options.push({value:'imported',label:models.db.name});
      const rows=[picker(document,{label:t('공력표','Table'),value:setup.aerodb?'imported':setup.aero,options,onChange:next=>{if(next!=='imported')void models.swapDb(next);}}).root];
      if(this.family==='surface'){
        const part=segmented(document,{full:true,size:'s',label:t('조종면','Surface'),value:this.surface,items:Object.entries(SURFACES).map(([key,[ko,en]])=>({id:key,label:t(ko,en)})),onChange:key=>{this.surface=key;this.paint();}});
        rows.push(part.root);
      }
      if(this.family==='rate')return [...rows,...this.keys.map(key=>{
        const rate=RATES[key.at(-1)],what=NAMES[key.slice(0,2)];
        const row=this.sample(key,'0,0',this.grid(key).values[0][0],this.symbol(key));
        if(rate&&what)row.title=t(rate[0]+'에 대한 '+what[0]+' 미계수',what[1]+' due to '+rate[1]);
        return row;
      })];
      return [...rows,...this.curveRows()];
    }
    const rows=Object.entries(base.fields).filter(([,field])=>field.group===id).map(([key,field])=>this.field(key,field));
    if(id==='airframe')for(const [key,value] of Object.entries(base.inertia_kg_m2))rows.push(this.el('div',{class:'adt-line'},this.el('span',{text:t('관성 모멘트','Moment of inertia')+' '+key}),this.el('b',{text:short(value)},this.el('small',{text:'kg·m²'}))));
    return this.keys.length?[...rows,...this.curveRows()]:rows;
  }

  // ---- the stage: the chosen curve large, the others of its family small beside it
  drawStage(){
    const {models}=this,key=this.curve,look=JSON.stringify([this.place(),key,models.setup,this.twin.exterior]);
    if(this.drawn===look){this.follow();return;}
    this.drawn=look;this.clear();
    if(!this.keys.length){this.portrait();return;}
    if(this.family==='rate'&&this.section==='aero'){this.bars();return;}
    this.pane.dataset.count=String(this.keys.length);
    const {document}=this.desk,figure=this.el('figure',{class:'am-graph','data-main':''},this.el('figcaption',{},this.el('b',{text:this.symbol(key)+' '+this.named(key)})));
    const canvas=this.el('canvas',{role:'img','aria-label':this.named(key)}),box=this.el('div',{class:'am-graph__body'},canvas);
    figure.append(box);
    this.pane.replaceChildren(figure);
    for(const other of this.keys.filter(id=>id!==key)){
      const item=graph(document,this.spec(other),this.t,null);
      item.node.append(this.el('button',{type:'button',class:'fd-choose','aria-label':this.symbol(other)+' '+this.named(other),title:this.named(other)}));
      item.node.lastChild.onclick=()=>{this.curves[this.place()]=other;this.paint();};
      this.graphs.push(item);this.pane.append(item.node);
    }
    const axes=curveAxes(this.section,key,this.grid(key)),{row,column}=this.spot(key);
    const x={'받음각 α (°)':this.t('받음각 α (°)','Angle of attack α (°)'),충전율:this.t('충전율','Charge'),'전진비 J':this.t('전진비 J','Advance ratio J')}[axes.x]??this.t('조종면 변위 (°)','Deflection (°)');
    this.main=coefficientPlot(canvas,this.grid(key),{...axes,x,y:this.symbol(key)+' '+this.named(key)+(key==='V_oc'?' (V)':'')},{row,column,changes:models.setup.edits[key]},i=>{this.rows[key]=i;this.draw();this.follow();});
  }
  follow(){const key=this.curve;if(this.main&&key)this.main.show({...this.spot(key),changes:this.models.setup.edits[key]});}
  spec(key){
    const {t}=this,grid=this.grid(key),{column}=this.spot(key),edits=this.models.setup.edits[key]??{};
    const x=this.section==='aero'?(grid.columns.length?t('받음각','Angle of attack'):t('변위','Deflection')):key==='V_oc'?t('충전율','Charge'):t('전진비','Advance ratio'),unit=this.section==='aero'?'°':'';
    return {title:this.symbol(key)+' '+this.named(key),kind:'lines',x:{label:(this.section==='aero'?(grid.columns.length?'α':'δ'):x)+(unit?' ('+unit+')':''),name:x,unit,digits:unit?0:2},y:{label:this.symbol(key),name:this.symbol(key),unit:'',digits:3},
      series:[{name:this.symbol(key),tone:'plain',x:grid.rows,y:grid.values.map((line,row)=>edits[row+','+column]??line[column])}]};
  }
  bars(){
    const {t}=this,rows=this.keys.map(key=>({name:this.symbol(key),value:this.models.setup.edits[key]?.['0,0']??this.grid(key).values[0][0]})).map(({name,value})=>({name,values:[{value,text:short(value),tone:'plain'}]}));
    const item=graph(this.desk.document,{title:t('동안정 미계수','Damping derivatives'),kind:'bars',unit:'',digits:3,signs:true,rows},t,null);
    this.graphs.push(item);this.pane.dataset.count='1';this.pane.replaceChildren(item.node);
  }
  // A part without curves: the aircraft itself with what it measures.
  portrait(){
    const {models,t}=this,{base,setup}=models,at=key=>setup.values[key]??base.fields[key]?.value;
    const box=this.el('div',{class:'fd-portrait__box'}),facts=[[t('주익 폭','Wingspan'),base.span_m,'m'],[t('주익 면적','Wing area'),at('area'),'m²'],[t('평균 시위','Mean chord'),base.chord_m,'m'],[t('이륙 중량','Take-off mass'),at('mass'),'kg']];
    this.pane.dataset.count='1';
    this.pane.replaceChildren(this.el('div',{class:'fd-stand'},box,this.el('dl',{},...facts.filter(([,value])=>value!=null).map(([name,value,unit])=>this.el('div',{},this.el('dt',{text:name}),this.el('dd',{text:short(value)},this.el('small',{text:unit})))))));
    box.append(this.el('img',{src:picture(this.twin.exterior==='skid'?'kp2a_skid':'kp2a'),alt:models.aircraft?.name??''}));
  }
  clear(){this.main?.stop();this.main=null;for(const item of this.graphs)item.stop();this.graphs=[];}
  destroy(){this.clear();this.pane.remove();}
}
