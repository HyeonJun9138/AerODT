// What the OpsSim studios build their panels from: element, field and card
// helpers over the design system's classes. A studio extends this and sets
// `this.document` before using it.
import {iconNode} from '../../../../platform/web/shell/icons.js';

export class StudioKit{
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else if(name==='dataset')Object.assign(node.dataset,value);
      else if(name in node&&name!=='list'&&name!=='form')node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  icon(name,size=18){return iconNode(this.document,name,{size,className:'adt-icon'});}
  // A button says what it does. Without a label it is an icon button, named by its title.
  button(label,{icon,primary,quiet,onclick,title,small=true}={}){
    const b=this.h('button',{type:'button',class:`adt-btn${primary?' adt-btn--primary':''}${quiet?' adt-btn--quiet':''}${small?' adt-btn--s':''}${label?'':' adt-icon-btn'}`,
      onclick,title:title??label});
    if(icon)b.append(this.icon(icon,16));
    if(label)b.append(this.h('span',{text:label}));else b.setAttribute('aria-label',title);
    return b;
  }
  field(label,control,unit){
    return this.h('label',{class:'vs-field'},this.h('span',{class:'vs-field__label',text:label}),
      this.h('span',{class:'vs-field__control'},control,unit?this.h('span',{class:'vs-field__unit',text:unit}):null));
  }
  numberInput(value,{min,max,step=1,onChange,label}){
    const input=this.h('input',{type:'number',class:'vs-input',value:String(value),min,max,step,'aria-label':label});
    input.onchange=()=>{
      const raw=Number(input.value);
      if(!Number.isFinite(raw)){input.value=String(value);return;}
      const clamped=Math.min(max??raw,Math.max(min??raw,raw));input.value=String(clamped);onChange(clamped);
    };
    return input;
  }
  textInput(value,{onChange,label,maxLength=80}){
    const input=this.h('input',{type:'text',class:'vs-input vs-input--text',value,maxLength,'aria-label':label});
    input.onchange=()=>{const text=input.value.trim();if(text)onChange(text);else input.value=value;};
    return input;
  }
  seg(options,current,onPick,label){
    const group=this.h('div',{class:'adt-seg vs-seg',role:'group','aria-label':label});
    for(const [id,text] of options)group.append(this.h('button',{type:'button',text,'aria-pressed':String(id===current),onclick:()=>onPick(id)}));
    return group;
  }
  dropdown(options,current,onPick,label){
    const select=this.h('select',{class:'vs-select','aria-label':label},...options.map(o=>this.h('option',{value:o.id,text:o.label})));
    select.value=current;select.onchange=()=>onPick(select.value);return select;
  }
  // A card's title may carry its explanation as a tooltip: card(['제목','설명'],...).
  card(title,...children){
    const [text,tip]=Array.isArray(title)?title:[title];
    return this.h('section',{class:'vs-card'},this.h('h3',{class:'vs-card__title',text,title:tip}),...children.filter(Boolean));
  }
  tile(label,value,note,state,tip){return this.h('div',{class:'vs-tile',dataset:state?{state}:{},title:tip},this.h('span',{class:'vs-tile__label',text:label}),
    this.h('strong',{class:'vs-tile__value',text:value}),note?this.h('span',{class:'vs-tile__note',text:note}):null);}
}

// A tile's note that says how a figure moved since the run before, or `otherwise` on a first run.
export function versus(now,before,otherwise,format=value=>String(Math.round(value*10)/10)){
  if(before===null||before===undefined||Math.abs(now-before)<1e-9)return otherwise;
  return `이전 ${format(before)} ${now>before?'▲':'▼'} ${format(Math.abs(now-before))}`;
}

// ---- the studio frame (design_system/DESIGN.md "바깥과 안"): what VertiSim and TrafficSim share over their scene.

// How much of a scene its floating parts cover, in pixels from each edge, so a drawing can be fitted into what
// is left in sight: the tool column at the left, the open docks of the panels, the scene's own tools row on top.
export function sceneInsets(scene,{tools=null,panels=null,topRow=null,gap=12}={}){
  const box=scene?.getBoundingClientRect?.();
  const none={left:0,right:0,top:0,bottom:0};
  if(!box?.width||!box?.height)return none;
  const rect=node=>{const r=node&&!node.hidden?node.getBoundingClientRect?.():null;return r?.width&&r?.height?r:null;};
  const open=side=>panels?.root&&!panels.root.hidden&&panels.root.dataset?.[side]==='open';
  // A dock is as tall as the scene; what it covers is as wide as its widest open panel.
  const widest=side=>Math.max(0,...[...(panels?.panels?.values?.()??[])].filter(entry=>entry.dock===side&&entry.open)
    .map(entry=>rect(entry.panel)?.width??0));
  let left=0,right=0,top=0,bottom=0;
  const column=rect(tools);if(column)left=column.right-box.left+gap;
  // On a phone held upright every dock is one sheet along the bottom (shell/scene_panels.js sheet()): it covers
  // the scene from its top edge down, whichever side its panels belong to.
  if(panels?.sheet?.()){
    const tops=[...(panels?.panels?.values?.()??[])].filter(entry=>entry.open).map(entry=>rect(entry.panel)?.top).filter(Number.isFinite);
    if(tops.length)bottom=box.bottom-Math.min(...tops)+gap;
    const row=rect(topRow);if(row)top=row.bottom-box.top+gap;
    return {left:Math.max(0,left),right:0,top:Math.max(0,top),bottom:Math.max(0,bottom)};
  }
  if(open('left')){const dock=rect(panels.docks.left);if(dock)left=Math.max(left,dock.left-box.left+widest('left')+gap);}
  if(open('right')){const dock=rect(panels.docks.right);if(dock)right=box.right-dock.right+widest('right')+gap;}
  if(open('bottom')){const dock=rect(panels.docks.bottom);if(dock)bottom=box.bottom-dock.top+gap;}
  const row=rect(topRow);if(row)top=row.bottom-box.top+gap;
  return {left:Math.max(0,left),right:Math.max(0,right),top:Math.max(0,top),bottom:Math.max(0,bottom)};
}

// A panel offered only where it means something (the 3D preview while the scene is the drawing, the replay while
// there is one): unavailable, its button goes and the panel closes without the operator's choice being written over;
// offered again, it comes back as the operator left it, or as it starts.
export function offerPanel(panels,id,available,start=true){
  const entry=panels?.panels?.get(id);if(!entry)return;
  entry.toggle.hidden=!available;
  if(!available){if(entry.open)panels.set(id,false,{save:false});return;}
  const wanted=typeof panels.saved?.[id]==='boolean'?panels.saved[id]:start;
  if(entry.open!==wanted)panels.set(id,wanted,{save:false});
}
// A failure said in one short line: the word, and the server's own words when it gave Korean ones; whatever else the
// error says (a script's or the network's) goes to the tooltip only.
export function failure(word,error){
  const detail=String(error?.message??'');
  return {text:Number.isFinite(error?.status)&&/[가-힣]/.test(detail)?`${word}: ${detail}`:word,detail};
}
// A panel whose head names what it shows now (버티포트 전체, the chosen FATO): its button keeps its own name.
export function retitlePanel(entry,title,meta=''){
  if(!entry)return;
  const name=entry.head?.querySelector?.('.adt-float__title');
  if(name&&name.textContent!==title)name.textContent=title;
  entry.panel?.setAttribute?.('aria-label',title);
  if(entry.meta&&entry.meta.textContent!==meta)entry.meta.textContent=meta;
}
