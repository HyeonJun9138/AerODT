// Every secondary Cesium widget on the page gives its WebGL context back when
// it closes. Found live: the map's own context - the oldest on the page - was
// evicted by the browser after a dozen camera restarts, and from then on every
// model on the map stopped drawing while the labels went on moving.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {releaseWidgetContext,releaseCanvasContext} from '../../../visualization/web/webgl_release.js';

function fakeCanvas({lost=false,extension=true,context=true}={}){
  const calls=[];
  const gl={isContextLost:()=>lost,getExtension:name=>{calls.push(['getExtension',name]);
    return name==='WEBGL_lose_context'&&extension?{loseContext(){calls.push(['loseContext']);}}:null;}};
  return {calls,canvas:{getContext(kind){calls.push(['getContext',kind]);return context&&kind==='webgl2'?gl:null;}}};
}

test('a destroyed widget has its context released, in that order',()=>{
  const {calls,canvas}=fakeCanvas();
  const events=[];
  const widget={canvas,destroyed:false,isDestroyed(){return this.destroyed;},destroy(){this.destroyed=true;events.push('destroy');}};
  assert.equal(releaseWidgetContext(widget),true);
  assert.deepEqual(events,['destroy']);
  assert.deepEqual(calls.filter(c=>c[0]!=='getContext'),[['getExtension','WEBGL_lose_context'],['loseContext']]);
  // Asking for the existing context, never creating a fresh one to lose.
  assert.deepEqual(calls[0],['getContext','webgl2']);
});

test('a widget that is already destroyed is not destroyed twice, but is still released',()=>{
  const {calls,canvas}=fakeCanvas();
  let destroys=0;
  const widget={canvas,isDestroyed:()=>true,destroy(){destroys++;}};
  assert.equal(releaseWidgetContext(widget),true);
  assert.equal(destroys,0);
  assert.ok(calls.some(c=>c[0]==='loseContext'));
});

test('nothing is done for no widget, no canvas, a lost context, or a missing extension',()=>{
  assert.equal(releaseWidgetContext(null),false);
  assert.equal(releaseWidgetContext({}),false);
  assert.equal(releaseCanvasContext(fakeCanvas({lost:true}).canvas),false);
  assert.equal(releaseCanvasContext(fakeCanvas({extension:false}).canvas),false);
  assert.equal(releaseCanvasContext(fakeCanvas({context:false}).canvas),false);
  assert.equal(releaseCanvasContext({getContext(){throw new Error('no gl');}}),false);
});

test('every secondary widget on the page closes through the release, not a bare destroy',()=>{
  // The map (globe.js) is the one context that must stay; everything else is
  // opened and closed while the page lives and must hand its context back.
  for(const path of [
                     'visualization/web/model_preview.js',
                     'visualization/web/twinning_map.js']){
    const source=readFileSync(path,'utf-8');
    assert.match(source,/import \{releaseWidgetContext\} from '\.\/webgl_release\.js'/,`${path} imports the release`);
    assert.match(source,/releaseWidgetContext\(this\.widget\);this\.widget=null/,`${path} releases on close`);
    assert.doesNotMatch(source,/this\.widget\?\.destroy\(\);this\.widget=null/,`${path} must not merely destroy`);
  }
});

test('the map says so when its context is taken away, instead of quietly losing its models',()=>{
  const globe=readFileSync('visualization/web/globe.js','utf-8');
  assert.match(globe,/v\.canvas\.addEventListener\('webglcontextlost'/);
  assert.match(globe,/this\.contextLost=true/);
  assert.match(globe,/새로고침/,'the only recovery is a reload, and the message says so');
});

test('a lost map cannot restart its old buffers on a tab return, a cover change or a second loss',async()=>{
  const {LiveGlobe}=await import('../../../visualization/web/globe.js');
  let release=0,warnings=0,called=0,resize=0,render=0;
  const map=Object.create(LiveGlobe.prototype);
  Object.assign(map,{viewer:{useDefaultRenderLoop:true,isDestroyed:()=>false,resize(){resize++;},
      canvas:{clientWidth:720,clientHeight:420},scene:{camera:{},requestRender(){render++;}}},
    timing:{breakContinuity(){}},resting:false,handheld:true,
    onWarning(){warnings++;},onGraphicsLost(){called++;},endWatchView(){}});
  const event={preventDefault(){release++;}};
  map.handleGraphicsLoss(event);
  assert.equal(map.contextLost,true);
  assert.equal(map.viewer.useDefaultRenderLoop,false);
  map.viewer.useDefaultRenderLoop=true;
  map.syncVisibility(false);
  assert.equal(map.viewer.useDefaultRenderLoop,false);
  map.handleGraphicsLoss(event);
  assert.equal(map.releaseForRest(),false);
  assert.deepEqual({release,called,warnings,render,resize},{release:2,called:1,warnings:1,render:0,resize:0});
  const released=Object.create(LiveGlobe.prototype);
  released.viewer={isDestroyed:()=>true};
  assert.doesNotThrow(()=>released.handleGraphicsLoss(event));
  assert.equal(released.contextLost,undefined);
});

test('flight rooms return both Cesium contexts and roll back the map if the feed could not start',()=>{
  const src=readFileSync('solutions/aam/flight_simulation/ui/drone_scene.js','utf8');
  assert.match(src,/import \{releaseWidgetContext\} from '\/visualization\/webgl_release.js'/);
  assert.match(src,/catch \(error\) \{\s*releaseWidgetContext\(this.map\);\s*throw error/);
  assert.match(src,/releaseWidgetContext\(this.feed\);\s*releaseWidgetContext\(this.map\);/);
  assert.doesNotMatch(src,/this\.(?:feed|map)\.destroy\(\)/);
});

test('closing a widget or viewer detaches size observers and frame hooks before Cesium teardown',async()=>{
  const {calmResize,paceWidget}=await import('../../../visualization/web/frame_pace.js');
  class Element{get clientWidth(){return 800;} get clientHeight(){return 600;}}
  for(const kind of ['widget','viewer','manual','manual then paced','failed teardown']){
    const events=new Map(),pre=new Set(),watching=new Set();
    const view={Element,addEventListener:(type,fn)=>events.set(type,fn),
      removeEventListener(type,fn){if(events.get(type)===fn)events.delete(type);},
      ResizeObserver:class{observe(el){this.el=el;watching.add(el);} disconnect(){watching.delete(this.el);}}};
    const {canvas}=fakeCanvas();
    const inner={canvas:Object.assign(new Element(),canvas),container:new Element(),render(){},resize(){},
      scene:{preUpdate:{addEventListener(fn){pre.add(fn);return ()=>pre.delete(fn);}}}};
    const owner=kind==='widget'?inner:{cesiumWidget:inner,canvas:inner.canvas,container:new Element(),resize(){}};
    const {render,resize}=inner,outer=owner.resize;
    let atDestroy;
    owner.destroy=()=>{
      atDestroy=[events.size,pre.size,watching.size,inner.render===render,inner.resize===resize,owner.resize===outer];
      if(kind==='failed teardown')throw Error('Cesium teardown failed');
    };
    if(kind.startsWith('manual'))calmResize(owner,{view});
    if(kind!=='manual')paceWidget(owner,{view});
    assert.equal(events.size,2);
    assert.equal(watching.size,kind==='widget'?2:3);
    assert.equal(releaseWidgetContext(owner),true);
    assert.deepEqual(atDestroy,[0,0,0,true,true,true],kind);
    for(const element of [inner.canvas,inner.container,owner.container]){
      assert.equal(Object.hasOwn(element,'clientWidth'),false);
      assert.equal(Object.hasOwn(element,'clientHeight'),false);
    }
  }
});
