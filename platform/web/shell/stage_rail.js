import {iconNode} from './icons.js';

// The work-area rail for the chosen solution: home, then each stage with its
// items. Items that open an existing work surface reuse that surface's own rail
// button (its handlers and open/active marks stay where they were); items not
// built yet get a button that opens their "준비 중" page. Buttons a solution
// does not use wait in a hidden holder, so nothing they own is lost.
export class StageRail{
  constructor({document=globalThis.document,list,existing=id=>document.getElementById(`mode-${id}`),onHome,onPlanned}){
    Object.assign(this,{document,list,existing,onHome,onPlanned});
    this.holder=document.createElement('li');this.holder.className='rail-holder';this.holder.hidden=true;
    this.holder.setAttribute('aria-hidden','true');
    this.created=[];
    this.original=[...list.children].map(row=>{
      const button=row.querySelector('.rail-button'),span=button?.querySelector('span');
      return {row,button,span,text:span?.textContent,title:button?.title,picture:button?.querySelector('svg')??null,
        label:button?.getAttribute('aria-label'),hidden:button?.hidden};
    });
  }
  restore(){
    if(![...this.list.children].includes(this.holder))return;
    this.park();
    for(const {row,button,span,text,title,label,hidden,picture} of this.original){
      if(!button)continue;
      if(span)span.textContent=text;
      const now=button.dataset.picture&&button.querySelector('svg');
      if(now&&picture&&now!==picture)now.replaceWith(picture);
      delete button.dataset.picture;
      button.title=title??'';button.hidden=hidden;
      if(label==null)button.removeAttribute('aria-label');else button.setAttribute('aria-label',label);
      delete button.dataset.stageItem;delete button.dataset.workLabel;
      row.append(button);
    }
    this.list.replaceChildren(...this.original.map(entry=>entry.row));
    delete this.list.dataset.solution;
  }
  item(button){const li=this.document.createElement('li');li.className='rail-item';li.append(button);return li;}
  label(button,text,title){
    const span=button.querySelector?.('span');
    if(span)span.textContent=text;
    button.title=title;button.setAttribute('aria-label',title);
  }
  button(id,icon,text,title){
    const d=this.document,button=d.createElement('button');
    button.type='button';button.id=id;button.className='rail-button';
    const span=d.createElement('span');span.textContent=text;
    button.append(iconNode(d,icon,{size:21,className:'icon'}),span);
    button.title=title;button.setAttribute('aria-label',title);
    this.created.push(button);return button;
  }
  // Every existing rail button goes back to the holder before a new layout.
  park(){
    for(const button of this.created)button.remove?.();
    this.created=[];
    for(const li of [...(this.list.children??[])]){
      if(li===this.holder)continue;
      const button=li.querySelector?.('.rail-button');
      if(button&&button.id&&!button.id.startsWith('mode-planned-')&&!button.id.startsWith('mode-locked-')&&button.id!=='mode-home')this.holder.append(button);
      li.remove?.();
    }
    if(this.holder.parent!==this.list&&this.holder.parentNode!==this.list)this.list.append(this.holder);
  }
  // [the rail button, its word here, its picture here when that is another one]
  showTools(tools){
    this.restore();
    this.park();
    const rows=tools.map(([id,label,icon])=>{
      const button=this.existing(id);
      this.label(button,label,label);
      const drawn=icon&&button.querySelector('svg');
      if(drawn){drawn.replaceWith(iconNode(this.document,icon,{size:18,className:'icon'}));button.dataset.picture=icon;}
      button.dataset.workLabel=label;
      return this.item(button);
    });
    this.list.replaceChildren(...rows,this.holder);
  }
  apply(solution){
    this.park();
    const prefix=solution.label;
    const home=this.button('mode-home','home','홈','홈, 솔루션 선택');
    home.onclick=()=>this.onHome?.();
    const nodes=[this.item(home)];
    let usesLibrary=false;
    for(const stage of solution.stages??[]){
      const heading=this.document.createElement('li');heading.className='rail-stage';heading.textContent=stage.label;
      heading.setAttribute('role','presentation');nodes.push(heading);
      for(const entry of stage.items??[]){
        const title=`${prefix} / ${stage.label} / ${entry.label}`;
        if(entry.state==='locked'){
          // Being reshaped for this solution: listed so the plan is visible, but it opens nothing yet.
          const locked=this.button(`mode-locked-${entry.id}`,entry.icon||'dot',entry.label,`${title}, 준비 중`);
          locked.dataset.state='locked';locked.disabled=true;locked.setAttribute('aria-disabled','true');
          nodes.push(this.item(locked));continue;
        }
        const existing=entry.opens&&entry.state!=='planned'&&entry.state!=='not_installed'?this.existing(entry.opens):null;
        if(existing){
          if(entry.opens==='library')usesLibrary=true;
          this.label(existing,entry.label,title);existing.dataset.stageItem=entry.id;existing.hidden=false;
          // The work page it opens is titled by the item, not by the old feature name.
          existing.dataset.workLabel=`${prefix} / ${entry.label}`;
          nodes.push(this.item(existing));continue;
        }
        const planned=this.button(`mode-planned-${entry.id}`,entry.icon||'dot',entry.label,`${title}, 준비 중`);
        planned.dataset.state='planned';
        planned.onclick=()=>this.onPlanned?.(entry,stage,solution);
        nodes.push(this.item(planned));
      }
    }
    if(!usesLibrary&&solution.library!==false){
      const library=this.existing('library');
      if(library){this.label(library,'라이브러리','라이브러리: 기체, 시설, 모델, 자료');library.dataset.workLabel='라이브러리';
        const li=this.item(library);li.className='rail-item rail-item--end';nodes.push(li);}
    }
    for(const node of nodes)this.list.insertBefore?this.list.insertBefore(node,this.holder):this.list.append(node);
    this.list.dataset.solution=solution.id;
    return nodes;
  }
}
