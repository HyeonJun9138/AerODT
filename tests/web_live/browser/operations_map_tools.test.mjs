import {platformWebResource} from './web_resource_paths.mjs';
// 시각화 on the UAM operations map (domains/uam/integrated_operations/workspace_tools.js): its two groups,
// 운항 요소 and 배경 지도, and the focus the page gives its button once the map has opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {OperationsMapTools,GROUP_OFF,QUIET_FOCUS} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');

class Node{
  constructor(tag){this.tagName=tag.toUpperCase();this.attrs={};this.children=[];this.parentElement=null;this.hidden=false;this.dataset={};this.listeners={};this.text='';}
  set className(value){this.attrs.class=value;}get className(){return this.attrs.class??'';}
  set textContent(value){this.text=String(value);this.children=[];}get textContent(){return this.text+this.children.map(child=>child.textContent).join('');}
  set innerHTML(_value){}get firstElementChild(){return this.children[0]??null;}
  setAttribute(key,value){this.attrs[key]=String(value);}getAttribute(key){return this.attrs[key]??null;}
  hasAttribute(key){return key in this.attrs;}removeAttribute(key){delete this.attrs[key];}
  adopt(nodes){for(const node of nodes){node.parentElement?.children.splice(node.parentElement.children.indexOf(node),1);node.parentElement=this;}return nodes;}
  append(...nodes){this.children.push(...this.adopt(nodes.filter(Boolean)));}
  prepend(...nodes){this.children.unshift(...this.adopt(nodes.filter(Boolean)));}
  replaceChildren(...nodes){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...nodes);}
  remove(){if(this.parentElement){this.parentElement.children.splice(this.parentElement.children.indexOf(this),1);this.parentElement=null;}}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  removeEventListener(type,fn){this.listeners[type]=(this.listeners[type]??[]).filter(item=>item!==fn);}
  emit(type,event={}){for(const fn of [...(this.listeners[type]??[])])fn({type,target:this,...event});}
  focus(){this.emit('focus');}
}
function fixture(){
  const listeners={};
  const document={body:new Node('body'),createElement:tag=>new Node(tag),
    addEventListener(type,fn){(listeners[type]??=[]).push(fn);},removeEventListener(type,fn){listeners[type]=(listeners[type]??[]).filter(item=>item!==fn);},
    emit(type,event={}){for(const fn of [...(listeners[type]??[])])fn({type,...event});},listeners};
  document.body.dataset.domain='uam';
  const button=new Node('button');button.setAttribute('id','layer-uam');button.setAttribute('aria-label','UAM 시각화 설정');
  const root=new Node('section');root.setAttribute('id','uam-display-menu');root.setAttribute('aria-label','UAM 시각화 설정');
  const layers=new Node('div');layers.setAttribute('id','uam-display-layers');root.append(layers);
  const menu={button,root,layers,isOpen:false,open(value){this.isOpen=value;}};
  const aircraftMenu={button:new Node('button'),open(){}};
  const settings=new Node('div');settings.setAttribute('id','display-settings');
  const baseLayers=new Node('section');baseLayers.setAttribute('id','map-visibility');baseLayers.dataset.domainOnly='uam';settings.append(baseLayers);
  const prediction=new Node('div');
  return {document,menu,aircraftMenu,baseLayers,prediction,settings};
}
// What app.js activateDomain does to every [data-domain-only] node when a domain is entered.
const enterDomain=(nodes,id)=>{for(const node of nodes)node.hidden=node.dataset.domainOnly!==id;};

test('시각화 shows one group at a time, and entering the domain again does not stand 배경 지도 back up',()=>{
  const f=fixture(),tools=new OperationsMapTools(f);
  tools.setActive(true);
  assert.equal(f.baseLayers.parentElement,f.menu.root,'배경 지도 moved into the sheet');
  assert.equal(f.menu.layers.hasAttribute(GROUP_OFF),false,'운항 요소 is the first group');
  assert.equal(f.baseLayers.hasAttribute(GROUP_OFF),true);
  // The page enters the domain after the tool is up (app.js openMode: setOperationsTools, then activateDomain).
  enterDomain([f.baseLayers],'uam');
  assert.equal(f.baseLayers.hidden,false,'the page keeps writing hidden for the domain');
  assert.equal(f.baseLayers.hasAttribute(GROUP_OFF),true,'and 배경 지도 still is not on show under 운항 요소');
  const [layersButton,backgroundButton]=tools.choices.map(choice=>choice.button);
  backgroundButton.onclick();
  assert.deepEqual([f.menu.layers.hasAttribute(GROUP_OFF),f.baseLayers.hasAttribute(GROUP_OFF)],[true,false]);
  assert.deepEqual([layersButton.getAttribute('aria-pressed'),backgroundButton.getAttribute('aria-pressed')],['false','true']);
  enterDomain([f.baseLayers],'uam');
  assert.equal(f.menu.layers.hasAttribute(GROUP_OFF),true,'the chosen group stays chosen');
  layersButton.onclick();
  assert.deepEqual([f.menu.layers.hasAttribute(GROUP_OFF),f.baseLayers.hasAttribute(GROUP_OFF)],[false,true]);
  // Leaving the map gives the settings their section back as it was; `hidden` stays the page's.
  tools.setActive(false);
  assert.equal(f.baseLayers.parentElement,f.settings);
  assert.equal(f.baseLayers.hasAttribute(GROUP_OFF),false);assert.equal(f.menu.layers.hasAttribute(GROUP_OFF),false);
  f.baseLayers.hidden=true;tools.setActive(true);tools.setActive(false);
  assert.equal(f.baseLayers.hidden,true,'the tool never writes hidden on the groups');
});

test('the group switch hides by the tool\'s own attribute, and the sheet is drawn like the satellite map\'s',()=>{
  const css=read('domains/uam/integrated_operations/workspace_tools.css');
  assert.match(css,/body\[data-workspace-mode="operations"\] #uam-display-menu \[data-map-tools-off\] \{display:none\}/);
  assert.match(css,/#uam-display-layers:not\(\[hidden\],\[data-map-tools-off\]\) \{display:grid/,'the grid of rows gives way to it');
  const tools=new OperationsMapTools(fixture());
  assert.match(tools.groups.className,/\badt-seg\b/,'the two groups are one segmented switch');
  assert.match(css,/\.adt-seg\.map-tools-groups \{display:grid; grid-template-columns:1fr 1fr;/);
  assert.doesNotMatch(css,/\.map-tools-groups button/,'the switch keeps the shared look rather than its own');
  // Every rule of the sheet and its switches takes its values from the tokens.
  const rules=[...css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([,selector])=>/map-tools|uam-display|display-layer|map-background/.test(selector));
  assert.ok(rules.length>=20,`${rules.length} rules`);
  for(const [,selector,body] of rules){
    assert.doesNotMatch(body,/#[0-9a-fA-F]{3,8}\b|rgba?\(/,`${selector.trim()}: no literal colours`);
    assert.doesNotMatch(body,/font-size:\d|font:(?:\d{3} )?\d+px/,`${selector.trim()}: type sizes from the tokens`);
  }
});

test('focus the page moves to 시각화 draws no ring unless the keyboard is in use',()=>{
  const f=fixture(),tools=new OperationsMapTools(f),button=f.menu.button;
  tools.setActive(true);
  // Straight from the address, or from a card pressed with the pointer: no key has been used.
  button.focus();
  assert.equal(button.hasAttribute(QUIET_FOCUS),true,'the map opened and the page put focus here');
  f.document.emit('keydown',{key:'Tab'});
  assert.equal(button.hasAttribute(QUIET_FOCUS),false,'a key brings the ring back');
  button.emit('blur');button.focus();
  assert.equal(button.hasAttribute(QUIET_FOCUS),false,'a keyboard user keeps the ring');
  f.document.emit('pointerdown');button.emit('blur');button.focus();
  assert.equal(button.hasAttribute(QUIET_FOCUS),true);
  f.document.emit('keydown',{key:'c',ctrlKey:true});
  assert.equal(button.hasAttribute(QUIET_FOCUS),true,'a shortcut with a modifier is not keyboard navigation');
  button.emit('blur');
  assert.equal(button.hasAttribute(QUIET_FOCUS),false,'leaving clears it');
  tools.setActive(false);button.focus();
  assert.equal(button.hasAttribute(QUIET_FOCUS),false,'off the operations map the button is the page\'s again');
  tools.destroy();
  assert.equal((f.document.listeners.keydown??[]).length+(f.document.listeners.pointerdown??[]).length,0,'destroy lets go of the page');
  const css=read('domains/uam/integrated_operations/workspace_tools.css');
  // Stronger than the frame's ring for the chips in its bar (#app-topbar #layers .chip:focus-visible, shell/app_sidebar.css).
  assert.match(css,/body\[data-workspace-mode="operations"\] #layers #layer-uam\[data-map-tools-quiet\]:focus-visible \{outline:none\}/);
});

test('the names the other tests and the satellite map rely on stay where they are',()=>{
  const source=read('domains/uam/integrated_operations/workspace_tools.js');
  assert.match(source,/el\('span',\{text:'시각화'\}\)/);assert.match(source,/el\('h2',\{text:'시각화'\}\)/);
  assert.doesNotMatch(source,/panel\.hidden=/,'the groups are never switched with hidden');
});
