import test from 'node:test';import assert from 'node:assert/strict';
import {WorkWindows,workPanelStyles,adoptedCopies,prepareCopies} from '../../../platform/web/work_windows.js';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
const fixture=()=>{const entries=[];const document={createElement:t=>new FakeElement(t),querySelectorAll:()=>[]};const workspace={create(o){const node=new FakeElement('section'),entry={...o,node};entries.push(entry);return {node,entry};},raise(){}};return {entries,document,workspace};};
test('the map launcher and setup window cover both plans and schedules',async()=>{
 const {OPERATIONS_TOOLS}=await import('../../../solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.js');
 const f=fixture(),w=new WorkWindows({...f,factories:{simulation:()=>({render(){}})}});
 w.open('simulation');
 assert.equal(new Map(OPERATIONS_TOOLS).get('simulation'),'시뮬레이션 설정');
 assert.equal(f.entries[0].label,'시뮬레이션 설정');
 w.destroy();
});
test('each launch owns a fresh controller and closing a form does not stop its simulation',()=>{
 const f=fixture();let stopped=0,closed=0;const controller=()=>({render(body){this.body=body;body.textContent='new';},close(){closed++;},destroy(){stopped++;}});
 const w=new WorkWindows({...f,factories:{simulation:controller}});const a=w.open('simulation'),b=w.open('simulation');a.controller.body.textContent='first draft';assert.notEqual(a.controller,b.controller);assert.equal(b.controller.body.textContent,'new');f.entries[0].onClose();assert.equal(closed,1);assert.equal(stopped,0);assert.equal(w.rows.size,1);w.destroy();assert.equal(stopped,2);
});
test('snapshot fanout updates all open monitors with the same immutable input reference',()=>{
 const f=fixture(),seen=[];const w=new WorkWindows({...f,factories:{live:()=>({render(){},observe(s){seen.push(s);}})}});w.open('live');w.open('live');const s=Object.freeze({entities:[]});w.observe(s);assert.deepEqual(seen,[s,s]);
});

test('single work window preserves its draft on repeated menu activation',()=>{
 const f=fixture();let shown=0;f.workspace.reveal=()=>shown++;const w=new WorkWindows({...f,singleton:true,factories:{simulation:()=>({render(body){body.textContent='draft';}})}});
 const a=w.open('simulation');a.body.textContent='edited';assert.equal(w.open('simulation'),a);assert.equal(a.body.textContent,'edited');assert.equal(shown,1);
});

test('unstyled work content stays invisible until every stylesheet has loaded',()=>{
 const f=fixture();const links=['/base.css','/forms.css'].map(href=>{const n=new FakeElement('link');n.setAttribute('href',href);return n;});f.document.querySelectorAll=()=>links;
 let visibleDuringRender;const w=new WorkWindows({...f,factories:{simulation:()=>({render(body){visibleDuringRender=body.style.visibility;}})}});
 const row=w.open('simulation'),styles=row.node.querySelectorAll('link');assert.equal(visibleDuringRender,'hidden');assert.equal(row.body.style.visibility,'hidden');
 styles[0].onload();assert.equal(row.body.style.visibility,'hidden');styles[1].onload();assert.equal(row.body.style.visibility,'visible');
});
test('stylesheet failure never reveals raw simulation controls',()=>{
 const f=fixture();const source=new FakeElement('link');source.setAttribute('href','/failed.css');f.document.querySelectorAll=()=>[source];
 const w=new WorkWindows({...f,factories:{simulation:()=>({render(){}})}}),row=w.open('simulation');row.node.querySelector('link').onerror();assert.equal(row.body.style.visibility,'hidden');assert.match(row.node.textContent,/스타일 불러오기 실패/);
});

test('while the sheets are on their way the window shows the shared loader: the tool\'s mark, its name, a bar',()=>{
 const f=fixture();const source=new FakeElement('link');source.setAttribute('href','/static/styles.css');f.document.querySelectorAll=()=>[source];
 const w=new WorkWindows({...f,factories:{stakeholders:()=>({render(){}})}}),row=w.open('stakeholders');
 const loader=row.node.querySelector('div');
 assert.equal(loader.getAttribute('class'),'adt-loader');assert.equal(loader.getAttribute('role'),'status');
 assert.equal(loader.querySelector('.adt-loader__label').textContent,'이해관계자 준비 중');
 assert.equal(loader.querySelector('.adt-loader__bar').getAttribute('aria-hidden'),'true');
 assert.match(row.node.querySelector('style').textContent,/\.adt-loader\{position:absolute;inset:0;/,'drawn from the window\'s own first rules, before any sheet');
 assert.doesNotMatch(row.node.querySelector('style').textContent,/#[0-9a-fA-F]{3,6}\b|rgba?\(/,'from the tokens');
 row.node.querySelector('link').onload();
 assert.equal(row.node.querySelector('div').getAttribute('id'),'drawer-body','gone once the sheets are in');
});

test('a window adopts copies of the page\'s own sheets and asks the server for nothing',()=>{
 // A sheet the page has loaded, with an @import, read the way a browser exposes it.
 const rule=cssText=>({cssText});
 const imported={href:'http://localhost/static/destination_loading.css',cssRules:[rule('.dl{color:var(--adt-color-text-1)}')]};
 const page={href:'http://localhost/static/styles.css',cssRules:[{href:'destination_loading.css',media:{mediaText:''},styleSheet:imported,cssText:'@import url("destination_loading.css");'},rule('.a{color:red}')]};
 const panels={href:'http://localhost/static/design_system/panels.css',cssRules:[rule(':host .b{margin:0}')]};
 const links=[[page,'/static/styles.css'],[panels,'/static/design_system/panels.css']].map(([sheet,href])=>{const n=new FakeElement('link');n.setAttribute('href',href);n.sheet=sheet;return n;});
 const made=[];
 class Sheet{constructor(options){this.options=options;made.push(this);}replaceSync(text){this.text=text;}}
 const document={createElement:t=>new FakeElement(t),querySelectorAll:()=>links,baseURI:'http://localhost/',defaultView:{CSSStyleSheet:Sheet}};
 const workspace={create(){const node=new FakeElement('section');node.attachShadow=()=>{const root=new FakeElement('shadow');root.adoptedStyleSheets=[];node.shadow=root;return root;};return {node,entry:{}};}};
 let visible;const w=new WorkWindows({document,workspace,factories:{analysis:()=>({render(body){visible=body.style.visibility;}}),library:()=>({render(){}})}});
 const first=w.open('analysis');
 assert.deepEqual(first.node.shadow.adoptedStyleSheets.map(sheet=>sheet.text.trim()),['.dl{color:var(--adt-color-text-1)}','.a{color:red}',':host .b{margin:0}'],'imports first, in order');
 assert.deepEqual(first.node.shadow.adoptedStyleSheets.map(sheet=>sheet.options.baseURL),[imported.href,page.href,panels.href],'each keeps its own base for its addresses');
 assert.equal(first.node.shadow.querySelectorAll('link').length,0,'no request for a sheet the page already has');
 assert.notEqual(visible,'hidden','styled at once: nothing hidden');assert.equal(first.node.shadow.querySelector('div').getAttribute('id'),'drawer-body','and no loader');
 w.open('library');
 assert.equal(made.length,3,'made once, shared by every window');
 // A sheet the page cannot read (not loaded yet) falls back to linking, with the loader.
 links[0].sheet=null;
 const other=new WorkWindows({document,workspace,factories:{analysis:()=>({render(){}})}}).open('analysis');
 assert.equal(other.node.shadow.querySelectorAll('link').length,2);
 assert.equal(other.node.shadow.querySelector('div').getAttribute('class'),'adt-loader');
});

test('the copies are made ahead in slices of whole rules, once a sheet, and a window that comes first finishes them',()=>{
 const rules=(name,count)=>Array.from({length:count},(_,i)=>({cssText:`.${name}${i}{color:red;padding:${'0'.repeat(1000)}}`}));
 const sheet=(href,cssRules)=>({href:'http://localhost'+href,cssRules}),link=(href,cssRules)=>{const n=new FakeElement('link');n.setAttribute('href',href);n.sheet=sheet(href,cssRules);return n;};
 const page=link('/static/styles.css',rules('page',90)),panels=link('/static/design_system/panels.css',rules('panel',40)),live=link('/static/live_twinning_panel.css',rules('live',3));
 const waiting=[];let read=0;
 class Sheet{replaceSync(text){this.text=text;read+=text.length;}}
 const document={createElement:t=>new FakeElement(t),querySelectorAll:()=>[page,panels,live],baseURI:'http://localhost/',defaultView:{CSSStyleSheet:Sheet}};
 prepareCopies(document,[page,panels],{idle:run=>waiting.push(run)});
 assert.equal(read,0,'nothing in the task that asks for it');
 const slices=[];
 for(let k=0;k<2;k++){const before=read;waiting.shift()();slices.push(read-before);}
 assert.ok(slices.every(size=>size>30000&&size<36000),`each slice is short: ${slices}`);
 // The first window opens now: it gets everything, in the order of the page, and what was made is not made again.
 const text=adoptedCopies(document,[page,panels]).map(copy=>copy.text).join('');
 assert.equal(text,[...page.sheet.cssRules,...panels.sheet.cssRules].map(rule=>rule.cssText+'\n').join(''));
 assert.equal(read,text.length);
 const before=read,withLive=adoptedCopies(document,[page,panels,live]);
 assert.equal(read-before,withLive.at(-1).text.length,'the live window adds only its own sheet');
 while(waiting.length)waiting.shift()();
 assert.equal(read,before+withLive.at(-1).text.length,'the slices find nothing left to do');
 // A sheet that cannot be copied is linked instead, the second time as the first.
 class Broken{replaceSync(){throw new Error('no');}}
 const other={...document,defaultView:{CSSStyleSheet:Broken}},fresh=link('/static/other.css',rules('other',2));
 assert.equal(adoptedCopies(other,[fresh]),null);assert.equal(adoptedCopies(other,[fresh]),null);
 for(let covers=0;covers<2;covers++)prepareCopies(other,[fresh],{idle:run=>waiting.push(run)});
 for(let k=0;k<9&&waiting.length;k++)waiting.shift()();
 assert.equal(waiting.length,0,'and it is not asked for again and again');
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8'),open=app.slice(app.indexOf("cover=covers.open('operations',{language,title:task"));
 assert.ok(open.indexOf('workWindows.prepareStyles()')<open.indexOf('await readyMap('),'asked for under the loading cover');
});

test('a work panel copies only its own local styles, not Cesium or every page stylesheet',()=>{
 const links=['/static/styles.css?v=2','/static/main_workspace.css?v=2','/static/live_twinning_panel.css','https://cesium.com/widgets.css'].map(href=>{
  const link=new FakeElement('link');link.setAttribute('href',href);return link;
 });
 const document={baseURI:'http://localhost:8766/',querySelectorAll:()=>links};
 assert.deepEqual(workPanelStyles(document,'analysis').map(link=>link.getAttribute('href')),['/static/styles.css?v=2']);
 assert.deepEqual(workPanelStyles(document,'live').map(link=>link.getAttribute('href')),['/static/styles.css?v=2','/static/live_twinning_panel.css']);
});

test('inside the work windows: folds look like folds, sections are not boxes in a box, the route mode reads as a state',()=>{
 const css=readFileSync(new URL('../../../platform/web/design_system/panels.css',import.meta.url),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
 const rule=selector=>{const at=css.indexOf(selector+'{');assert.ok(at>=0,`${selector} has a rule`);return css.slice(at+selector.length+1,css.indexOf('}',at));};
 // styles.css takes the marker off every summary: each fold in these windows draws the chevron of the settings window.
 const folds=':host :is(.sim-advanced-settings,.dm-planning-advanced,.vp-ground-settings,.stakeholder-detail-section,.pilot-settings,.psu-timeline-disclosure,.oa-definitions)';
 assert.match(rule(folds+'>summary::before'),/content:"";[^}]*border-right:1\.5px solid currentColor;border-bottom:1\.5px solid currentColor;[^}]*transform:rotate\(-45deg\)/);
 assert.match(rule(folds+'[open]>summary::before'),/rotate\(45deg\)/);
 assert.match(rule(':host .psu-timeline-disclosure>summary::after'),/content:none/,'no 9 px 펼치기 words beside the chevron');
 assert.match(rule(':host button.sim-toggle::before'),/content:"";/,'the saved list folds with the same chevron, not ▸ ▾');
 assert.match(rule(':host .dm-head::after'),/rotate\(45deg\)/,'a step head says it folds');
 // One column of sections with hairlines between them, the only boxes being the cards and lists inside.
 for(const selector of [':host .dm-step',':host .library-group',':host .sim-advanced-settings'])
  assert.match(rule(selector),/border:0;border-top:1px solid var\(--adt-color-border\);[^}]*border-radius:0/,`${selector} is a section, not a box`);
 assert.match(rule(':host .route-status::before'),/border-radius:50%/,'보기 is a state with its dot, not one more button');
 assert.match(rule(':host .vp-report-form+.vp-note'),/display:none/,'the drafts disclaimer is not always on screen');
 // Tokens only: no literal colour, no type size in pixels.
 assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
 assert.doesNotMatch(css,/font-size:[1-9]/,'(0 only hides the model shelf\'s leftover glyph)');
});

test('an explicit view is selected before first render and before revealing the retained window',()=>{
  const f=fixture(),steps=[];
  f.workspace.reveal=()=>steps.push('reveal');
  const w=new WorkWindows({...f,singleton:true,factories:{simulation:()=>({selectView:v=>steps.push(v),render:()=>steps.push('render')})}});
  const first=w.open('simulation','records');
  assert.equal(w.open('simulation','multi'),first);
  assert.equal(w.open('simulation'),first);
  assert.deepEqual(steps,['records','render','multi','reveal','reveal']);
  w.destroy();
});
