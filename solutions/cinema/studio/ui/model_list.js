// The models: search, four kinds, picture tiles two abreast. It stands in the middle of the sidebar
// (model_gallery_studio.js puts it there).
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {empty,searchField,segmented,tiles} from '../../../../platform/web/design_system/parts.js';
import {listGroups} from './gallery_index.js';
import {KINDS,kindOf,modelName} from './model_names.js';

export class ModelList{
  constructor({document,choose,retry}){
    Object.assign(this,{document,choose,retry});this.index=null;this.chosen=null;this.kind=KINDS[0].id;this.groups=[];
    this.search=searchField(document,{label:'모델 검색',onInput:()=>this.paint()});
    this.kinds=segmented(document,{items:KINDS.map(({id,label})=>({id,label})),value:this.kind,label:'종류',full:true,size:'s',
      onChange:id=>{this.kind=id;this.search.set('');this.paint();}});
    this.list=buildElement(document,'div',{class:'mg-list'});
    this.root=buildElement(document,'div',{class:'mg-models',role:'region','aria-label':'모델'},this.search.root,this.kinds.root,this.list);
  }
  fill(index){this.index=index;this.paint();}
  fail(detail=''){
    const note=empty(this.document,'모델 목록 수신 실패',{label:'다시 시도',press:()=>this.retry()});note.title=detail;
    this.list.replaceChildren(note);
  }
  // The model on the stage. One of another kind (remembered from before) turns the list to its kind.
  set(asset){
    this.chosen=asset?.id??null;
    if(asset&&!this.search.value&&this.kind!=='all'&&kindOf(asset.group)!==this.kind){this.kind=kindOf(asset.group);this.paint();}
    this.mark();
  }
  lock(on){this.list.inert=on;}
  // A search looks through all of them.
  paint(){
    if(!this.index)return;
    const query=this.search.value.trim(),kind=query?'all':this.kind,wanted=KINDS.find(item=>item.id===kind).groups;
    this.kinds.set(kind);
    const found=listGroups(this.index,{query,nameOf:modelName}).filter(entry=>!wanted||wanted.includes(entry.id));
    this.groups=found.map(({label,assets})=>({label,part:tiles(this.document,{label,items:assets.map(asset=>({id:asset.id,label:modelName(asset),image:asset.thumbnail})),
      onChange:id=>{if(id!==this.chosen)this.choose(id);return false;}})}));
    for(const {part} of this.groups)for(const node of part.root.children){
      node.setAttribute('data-sound','ui.tick');node.title=node.querySelector('.adt-tile__name').textContent;
    }
    this.list.replaceChildren(...found.length?this.groups.flatMap(({label,part})=>found.length>1?[buildElement(this.document,'h3',{text:label}),part.root]:[part.root])
      :[empty(this.document,'맞는 모델 없음')]);
    this.mark();
  }
  mark(){for(const {part} of this.groups)part.set(this.chosen);}
}
