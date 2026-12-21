// A mode's loading screen entered from its card: the mark stays, the screen changes
// around it, the mark travels to its place, and the screen stays for one loop of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModeLoadingEntry,MARK_LOOP_MS} from '../../../../user_application/web/shell/mode_loading_entry.js';

class Node{
  constructor(className='',{rect=null,matrix=null,mode=null}={}){
    Object.assign(this,{className,rect,matrix,children:[],parent:null,dataset:{},style:{},attributes:{},inert:false,animations:[],open:false});
    if(mode)this.dataset.mode=mode;
  }
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}return this;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;}
  contains(other){for(let node=other;node;node=node.parent)if(node===this)return true;return false;}
  *walk(){for(const child of this.children){yield child;yield* child.walk();}}
  matches(selector){return selector==='[data-mode]'?'mode' in this.dataset:this.className.split(' ').includes(selector.slice(1));}
  querySelector(selector){for(const node of this.walk())if(node.matches(selector))return node;return null;}
  querySelectorAll(selector){return [...this.walk()].filter(node=>node.matches(selector));}
  setAttribute(name,value){this.attributes[name]=value;}
  cloneNode(){return new Node(this.className);}
  getBoundingClientRect(){return this.rect;}
  getScreenCTM(){return this.matrix;}
  animate(keyframes,options){
    const animation={keyframes,options,cancelled:false,effect:{target:this},cancel(){this.cancelled=true;}};
    this.animations.push(animation);return animation;
  }
}

const CARD_MARK={left:900,top:440,width:40,height:40};
// The loading mark is drawn 160 by 98 in a view of -40 -15 128 78: its own 48-unit square
// is 60 px wide, 50 px in and 18.75 px down.
const LOADING_MARK={left:720,top:400,width:160,height:98};
const LOADING_VIEW={a:1.25,d:1.25,e:770,f:418.75};

function screen({reduce=false,cardMark=CARD_MARK,wings=[2400,2400,2400],opens=true}={}){
  const shell=new Node('home-shell'),card=new Node('home-card',{mode:'operations'}),other=new Node('home-card',{mode:'vertiport'});
  const drawn=new Node('studio-brand__mark',{rect:cardMark});
  card.append(drawn);other.append(new Node('studio-brand__mark',{rect:{left:900,top:380,width:40,height:40}}));
  shell.append(other,card);
  const directory=new Node('home').append(shell);
  const mark=new Node('operations-loading-mark',{rect:LOADING_MARK,matrix:LOADING_VIEW});
  const wingNodes=wings.map(()=>new Node('mark-flight'));
  mark.append(...wingNodes);
  const label=new Node('label'),bar=new Node('operations-loading-bar');
  const loading=new Node('operations-loading').append(mark,label,bar);
  const drawnBy=(target,duration)=>({effect:{target,getComputedTiming:()=>({duration})},currentTime:0});
  const pageAnimations=[...wingNodes.map((wing,index)=>drawnBy(wing,wings[index])),drawnBy(bar,1200)];
  // What the page reports includes what this module started itself.
  loading.getAnimations=()=>[...pageAnimations,...mark.animations,...label.animations];
  const timers=[];let clock=1000;
  const opened=[];
  const open=()=>{opened.push(clock);shell.closedWith=shell.animations.map(a=>a.cancelled);if(opens)loading.open=true;};
  const entry=new ModeLoadingEntry({document:{},window:{matchMedia:query=>({matches:reduce&&/reduce/.test(query)})},directory,loading,
    now:()=>clock,setTimer:(fn,ms)=>{const timer={fn,ms,at:clock+ms};timers.push(timer);return timer;},
    clearTimer:timer=>{timers.splice(timers.indexOf(timer),1);}});
  const run=()=>{const timer=timers.shift();clock=timer.at;timer.fn();return timer;};
  return {entry,directory,shell,card,drawn,loading,mark,label,bar,pageAnimations,timers,opened,open,run,
    advance:ms=>{clock+=ms;},item:{id:'operations'}};
}

// Where a point of the loading mark is drawn at the start of its travel.
function atStart(s,x,y){
  const [, dx, dy, scale]=s.mark.animations[0].keyframes[0].transform.match(/^translate\((-?[\d.]+)px,(-?[\d.]+)px\) scale\(([\d.]+)\)$/).map(Number);
  const middleX=LOADING_MARK.left+LOADING_MARK.width/2,middleY=LOADING_MARK.top+LOADING_MARK.height/2;
  return [middleX+dx+scale*(x-middleX),middleY+dy+scale*(y-middleY)];
}
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-6,`${actual} is not ${expected}`);

test('the page around the card fades while its mark stands still, and only then does the screen change',()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);
  assert.deepEqual(s.opened,[],'nothing has opened yet');
  const stand=s.directory.children.at(-1);
  assert.equal(stand.attributes['data-carried-mark'],'','a copy of the mark, outside what fades');
  assert.deepEqual({left:stand.style.left,top:stand.style.top,width:stand.style.width,height:stand.style.height,position:stand.style.position},
    {left:'900px',top:'440px',width:'40px',height:'40px',position:'fixed'});
  assert.equal(s.shell.inert,true,'and nothing else can be chosen meanwhile');
  assert.deepEqual(s.shell.animations.map(a=>[a.keyframes,a.options.fill]),[[[{opacity:0}],'forwards']]);
  assert.equal(stand.animations.length,0);
  assert.equal(s.timers.length,1);assert.equal(s.timers[0].ms,s.shell.animations[0].options.duration);
  s.run();
  assert.equal(s.opened.length,1);
  assert.deepEqual(s.shell.closedWith,[false],'home was still faded when it closed');
  assert.equal(s.shell.animations[0].cancelled,true,'and is put back as it was once closed');
  assert.equal(s.shell.inert,false);assert.equal(s.directory.children.includes(stand),false);
});

test('the loading mark begins exactly over the card\'s and travels to its own place',()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);s.run();
  const [travel]=s.mark.animations;
  assert.equal(travel.keyframes[1].transform,'none');
  assert.equal(travel.options.fill,'backwards','so the first frame is already over the card');
  // The mark's own square within the wider drawing, corner to corner.
  const [left,top]=atStart(s,770,418.75),[right,bottom]=atStart(s,830,478.75);
  near(left,900);near(top,440);near(right,940);near(bottom,480);
  for(const other of [s.label,s.bar]){
    assert.deepEqual(other.animations.map(a=>a.keyframes),[[{opacity:0},{opacity:1}]],'the rest of the screen comes in around it');
    assert.equal(other.animations[0].options.fill,'backwards');
    assert.ok(other.animations[0].options.delay>=.75*travel.options.duration,'only once the mark, which crosses them, has all but arrived');
  }
});

test('the wings begin in their places, and the screen stays for one loop of them',async()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);s.run();
  assert.deepEqual(s.pageAnimations.map(a=>a.currentTime),[912,912,912,0],'the wings, and not the bar');
  assert.ok(s.mark.animations[0].options.duration<=912-215-100,'they stay there, the earliest of them too, until a moment after the mark has arrived');
  let closed=false;
  const held=s.entry.held().then(()=>{closed=true;});
  await Promise.resolve();
  assert.equal(closed,false);assert.equal(s.timers.length,1);assert.equal(s.timers[0].ms,2400);
  s.run();await held;
  assert.equal(closed,true);
  await s.entry.held();
  assert.equal(s.timers.length,0,'asked again, there is nothing left to wait for');
});

test('the time the map took counts toward the loop, and a slow map is not held at all',async()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);s.run();
  s.advance(1000);
  const held=s.entry.held();
  assert.equal(s.timers[0].ms,1400);s.run();await held;
  const slow=screen();
  slow.entry.enterFrom(slow.item,slow.open);slow.run();
  slow.advance(5000);
  await slow.entry.held();
  assert.equal(slow.timers.length,0);
});

test('a page that draws no loop is held for the usual one',()=>{
  const s=screen({wings:[]});
  s.entry.enterFrom(s.item,s.open);s.run();
  void s.entry.held();
  assert.equal(s.timers[0].ms,MARK_LOOP_MS);
});

test('with motion reduced the screen opens at once and closes as soon as it can',async()=>{
  const s=screen({reduce:true});
  s.entry.enterFrom(s.item,s.open);
  assert.equal(s.opened.length,1);assert.equal(s.timers.length,0);
  assert.equal(s.directory.children.length,1,'no copy of the mark');
  assert.equal(s.shell.animations.length+s.mark.animations.length+s.label.animations.length,0);
  assert.equal(s.shell.inert,false);
  assert.deepEqual(s.pageAnimations.map(a=>a.currentTime),[0,0,0,0]);
  await s.entry.held();
  assert.equal(s.timers.length,0);
});

test('a card without a drawn mark opens the old way',()=>{
  const s=screen({cardMark:{left:0,top:0,width:0,height:0}});
  s.entry.enterFrom(s.item,s.open);
  assert.equal(s.opened.length,1);assert.equal(s.timers.length,0);
  const unknown=screen();
  unknown.entry.enterFrom({id:'nowhere'},unknown.open);
  assert.equal(unknown.opened.length,1);assert.equal(unknown.timers.length,0);
});

test('a choice that opens no loading screen leaves home as it was and holds nothing',async()=>{
  const s=screen({opens:false});
  s.entry.enterFrom(s.item,s.open);s.run();
  assert.equal(s.opened.length,1);
  assert.equal(s.shell.animations[0].cancelled,true);assert.equal(s.shell.inert,false);
  assert.equal(s.directory.children.length,1);
  assert.equal(s.mark.animations.length,0);
  await s.entry.held();
  assert.equal(s.timers.length,0);
});

test('a second choice in the moment before the screen changes is not taken',()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);s.entry.enterFrom(s.item,s.open);
  assert.equal(s.timers.length,1);assert.equal(s.directory.children.length,2);
  s.run();
  assert.equal(s.opened.length,1);
});

test('home is put back even when opening fails',()=>{
  const s=screen();
  s.entry.enterFrom(s.item,()=>{throw new Error('no map');});
  assert.throws(()=>s.run(),/no map/);
  assert.equal(s.shell.animations[0].cancelled,true);assert.equal(s.shell.inert,false);
  assert.equal(s.directory.children.length,1);
});

test('leaving the page ends what was pending and releases what was held',async()=>{
  const s=screen();
  s.entry.enterFrom(s.item,s.open);
  s.entry.destroy();
  assert.equal(s.timers.length,0);assert.equal(s.opened.length,0);
  assert.equal(s.shell.animations[0].cancelled,true);assert.equal(s.shell.inert,false);assert.equal(s.directory.children.length,1);
  const held=screen();
  held.entry.enterFrom(held.item,held.open);held.run();
  const waiting=held.entry.held();
  held.entry.destroy();
  await waiting;
  assert.equal(held.timers.length,0);
});
