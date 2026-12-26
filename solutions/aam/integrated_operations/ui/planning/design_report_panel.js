import {buildElement} from '../../../../../platform/web/dom_builder.js';

export const REPORT_KINDS=[['combined','버티포트와 항로 통합'],['vertiports','버티포트 설계'],['routes','항로 설계']];
const BASE='/api/simulation/design-reports';
export async function reportRequest(path,{body,signal}={}) {
  const response=await fetch(BASE+path,{method:body?'POST':'GET',signal,cache:'no-store',
    headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.message??(response.status===404?'보고서 기능 미적용, 웹 서버 재시작 필요':'보고서 요청 실패'));
  return result;
}
async function rendererFactory() {
  const {DesignReportRenderer}=await import('/visualization/design_report_render.js');
  return new DesignReportRenderer();
}

export class DesignReportPanel {
  constructor({document=globalThis.document,request=reportRequest,createRenderer=rendererFactory}={}) {
    Object.assign(this,{document,request,createRenderer});
    this.ports=[];this.selected=new Set();this.sequence=0;this.busy=false;
    this.visibility=()=>{if(document.hidden)this.cancel();};
    this.pagehide=()=>this.deactivate();
  }
  el(tag,props={},...children){return buildElement(this.document,tag,props,...children);}
  render(host) {
    this.deactivate();this.active=true;this.host=host;host.textContent='';
    this.ports=[];this.selected=new Set();
    this.document.addEventListener?.('visibilitychange',this.visibility);
    this.document.defaultView?.addEventListener('pagehide',this.pagehide);
    this.kind=this.el('select',{'aria-label':'보고서 종류',id:'design-report-kind'},
      ...REPORT_KINDS.map(([value,text])=>this.el('option',{value,text})));
    this.kind.value='combined';
    this.title=this.el('input',{type:'text',maxlength:'100',placeholder:'기본 제목 사용',id:'design-report-title','aria-label':'보고서 제목'});
    this.group=this.el('select',{'aria-label':'시설 그룹',id:'design-report-group',onchange:()=>this.chooseGroup()});
    this.list=this.el('div',{class:'design-report-ports',role:'group','aria-label':'보고서에 포함할 버티포트'});
    this.summary=this.el('p',{class:'design-report-summary',text:'불러오는 중'});
    this.status=this.el('p',{class:'design-report-status',role:'status','aria-live':'polite'});
    this.progress=this.el('progress',{max:'100',value:'0','aria-label':'보고서 생성 진행률'});this.progress.hidden=true;
    this.start=this.el('button',{type:'button',id:'design-report-generate',text:'보고서 만들기',disabled:'',onclick:()=>{this.ready=this.generate();}});
    this.stop=this.el('button',{type:'button',text:'취소',onclick:()=>this.cancel()});this.stop.hidden=true;
    this.reload=this.el('button',{type:'button',text:'목록 새로고침',onclick:()=>{this.ready=this.load();}});
    this.downloads=this.el('div',{class:'design-report-downloads'});
    // The tab names the page; what goes into the report is said on hover over the button that makes it.
    this.start.title='저장된 버티포트와 항로를 Word 보고서, 그림과 좌표 자료로 정리\n항로는 선택 시설에 연결된 저장 항로망 포함, 저장하지 않은 편집 내용은 제외\n3D 모델은 흰 배경, 배치도는 FATO, 주기장, 충전 설비와 함께 생성\n위치는 위경도와 시군 참고값 제공';
    const form=this.el('section',{class:'design-report', 'aria-label':'설계 보고서'},
      this.el('label',{class:'design-report-field'},this.el('span',{text:'보고서 종류'}),this.kind),
      this.el('label',{class:'design-report-field'},this.el('span',{text:'제목 (선택)'}),this.title),
      this.el('label',{class:'design-report-field'},this.el('span',{text:'시설 그룹'}),this.group),this.summary,this.list,
      this.el('div',{class:'design-report-actions'},this.start,this.stop,this.reload),this.progress,this.status,this.downloads);
    host.append(form);this.ready=this.load();return form;
  }
  async load() {
    if(this.busy||!this.active)return;
    this.controller?.abort();const controller=new AbortController();this.controller=controller;
    const sequence=++this.sequence;this.start.disabled=true;this.status.textContent='불러오는 중';
    try {
      const data=await this.request('/catalog',{signal:controller.signal});
      if(!this.active||sequence!==this.sequence)return;
      // A list read anew must not take back what was ticked before it or while it was on its way: only new ports are added.
      const before=new Set((this.ports??[]).map(p=>p.id)),group=this.group.value;
      this.selected=new Set(data.ports.map(p=>p.id).filter(id=>!before.has(id)||this.selected.has(id)));
      this.ports=data.ports;this.maxPorts=data.max_ports;this.nodeCount=data.counts.nodes;
      this.group.textContent='';this.group.append(this.el('option',{value:'',text:'전체 그룹'}));
      for(const name of [...new Set(this.ports.map(p=>p.group||'미분류'))].sort())this.group.append(this.el('option',{value:name,text:name}));
      this.group.value=this.ports.some(p=>(p.group||'미분류')===group)?group:'';this.paintList();this.status.textContent='';
    } catch(error) {if(sequence===this.sequence&&this.active&&!controller.signal.aborted)this.status.textContent=error.message;}
  }
  chooseGroup() {
    if(this.busy)return;
    this.selected=new Set(this.ports.filter(p=>!this.group.value||(p.group||'미분류')===this.group.value).map(p=>p.id));this.paintList();
  }
  paintList() {
    this.list.textContent='';
    for(const port of this.ports) {
      const checkbox=this.el('input',{type:'checkbox','aria-label':`${port.id} ${port.name}`});
      checkbox.checked=this.selected.has(port.id);checkbox.disabled=this.busy;
      checkbox.onchange=()=>{if(this.busy)return;if(checkbox.checked)this.selected.add(port.id);else this.selected.delete(port.id);this.updateSummary();};
      this.list.append(this.el('label',{class:'design-report-port'},checkbox,
        this.el('span',{},this.el('strong',{text:`${port.id} ${port.name}`}),this.el('small',{text:port.group||'미분류'}))));
    }
    this.updateSummary();
  }
  updateSummary() {
    const count=this.selected.size;
    this.summary.textContent=`${this.ports.length}곳 중 ${count}곳 선택 (한 번에 최대 ${this.maxPorts??64}곳)`;
    this.start.disabled=this.busy||count>(this.maxPorts??64)||(!count&&(this.ports.length>0||!this.nodeCount));
  }
  setBusy(busy) {
    this.busy=busy;this.stop.hidden=!busy;this.progress.hidden=!busy;
    for(const input of [this.kind,this.title,this.group,this.reload,...this.list.querySelectorAll('input')])input.disabled=busy;
    this.updateSummary();
  }
  async generate() {
    if(this.busy||!this.active||this.start.disabled)return;
    const selection={kind:this.kind.value,title:this.title.value.trim(),port_ids:this.selected.size===this.ports.length?null:[...this.selected]};
    const sequence=++this.sequence,controller=new AbortController();this.controller=controller;
    this.downloads.textContent='';this.setBusy(true);this.progress.value=0;this.status.textContent='설계 스냅샷 추출 중…';
    let renderer;
    const current=()=>this.active&&sequence===this.sequence&&!controller.signal.aborted;
    try {
      const snapshot=await this.request('/snapshot',{body:selection,signal:controller.signal});
      if(!current())return;
      const images={};
      if(selection.kind!=='routes') {
        renderer=await this.createRenderer();
        if(!current())return;
        this.renderer=renderer;
        for(let i=0;i<snapshot.ports.length;i++) {
          const port=snapshot.ports[i];this.status.textContent=`3D 모델 ${i+1}/${snapshot.ports.length} (${port.name})`;
          images[port.id]=await renderer.render(port,controller.signal);
          if(!current())return;
          this.progress.value=10+Math.round((i+1)/snapshot.ports.length*65);
        }
      }
      renderer?.destroy();renderer=null;this.renderer=null;
      this.status.textContent='항로, 배치도, Word 문서 생성 중…';this.progress.value=80;
      const result=await this.request('/build',{body:{...selection,revision:snapshot.revision,images},signal:controller.signal});
      if(!current())return;
      this.progress.value=100;this.status.textContent='완료, Word 보고서와 그림 및 좌표 자료 내려받기 가능';
      for(const [href,label] of [[result.word_url,'Word 보고서 다운로드'],[result.assets_url,'그림과 좌표 ZIP 다운로드']]) {
        if(!/^\/api\/simulation\/design-reports\/[a-f0-9]{32}\/(word|assets)$/.test(href))throw new Error('다운로드 주소 오류');
        this.downloads.append(this.el('a',{href,download:'',text:label}));
      }
    } catch(error) {if(current())this.status.textContent=error.message;}
    finally {renderer?.destroy();if(this.renderer===renderer)this.renderer=null;if(sequence===this.sequence&&this.active)this.setBusy(false);}
  }
  cancel() {
    this.sequence++;this.controller?.abort();this.controller=null;this.renderer?.destroy();this.renderer=null;
    if(this.busy&&this.active){this.setBusy(false);this.status.textContent='요청 취소, 다시 만들기 가능';}
  }
  deactivate() {
    this.cancel();this.active=false;
    this.document.removeEventListener?.('visibilitychange',this.visibility);
    this.document.defaultView?.removeEventListener('pagehide',this.pagehide);
  }
}
