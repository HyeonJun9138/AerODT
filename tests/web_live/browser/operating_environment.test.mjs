import test from 'node:test';
import assert from 'node:assert/strict';
import {OperatingEnvironment} from '../../../solutions/aam/integrated_operations/ui/operations/operating_environment.js';

test('reported ports/routes replace the displayed environment and return to saved Simulation on toggle',async()=>{
  let source='physical';const calls=[];
  const globe={showVertiports:async p=>calls.push(p),showRoutes:async n=>calls.push(n),setScenarioPassengers:()=>{}};
  const view=new OperatingEnvironment({globe:()=>globe,readRevision:async()=>({revision:source}),
    read:async()=>({source,revision:source,vertiports:[source+'-port'],network:source+'-routes'})});
  await view.refresh();await view.refresh();assert.deepEqual(calls,[['physical-port'],'physical-routes']);
  source='scenario';await view.refresh();assert.deepEqual(calls.slice(2),[['scenario-port'],'scenario-routes']);
  view.close();source='physical';await view.refresh();assert.equal(calls.length,4);
});

test('environment transfer overlaps activation but only an active map can place decks or report them',async()=>{
  for(const fails of [false,true]){
    let activate,reject;
    const ready=new Promise((resolve,fail)=>{activate=resolve;reject=fail;});
    const calls=[], globe={showVertiports(ports,tell){calls.push('deck');tell(1,ports.length);},
      showRoutes(){calls.push('routes');}};
    const view=new OperatingEnvironment({globe:()=>globe,read:async()=>{
      calls.push('read');return {revision:'day',vertiports:[{}],network:{}};
    }});
    const opening=view.refresh({ready,onPlaced:(n,total)=>calls.push([n,total])});
    assert.equal(view.refresh(),opening);
    await Promise.resolve();
    assert.deepEqual(calls,['read']);
    if(fails)reject(new Error('map closed'));else activate();
    assert.equal(await opening,!fails);
    assert.deepEqual(calls,fails?['read']:['read','deck',[1,1],'routes']);
  }
});

test('closing during a slow environment read does not redraw the map',async()=>{
  let resolve;const calls=[];
  const view=new OperatingEnvironment({globe:()=>({showVertiports:p=>calls.push(p)}),
    readRevision:async()=>({revision:'next'}),read:()=>new Promise(r=>resolve=r)});
  const pending=view.refresh();await Promise.resolve();view.close();resolve({source:'physical',revision:'next',vertiports:[]});
  await pending;assert.equal(calls.length,0);
});

test('entry and the background poll wait for the same rendered ports and routes',async()=>{
  let finishRoutes,reads=0;
  const routes=new Promise(resolve=>{finishRoutes=resolve;});
  const view=new OperatingEnvironment({globe:()=>({showVertiports:async()=>{},showRoutes:()=>routes}),
    readRevision:async()=>({revision:'seoul'}),read:async()=>{reads++;return {revision:'seoul',vertiports:[],network:{}};}});
  const poll=view.refresh(),entry=view.refresh();
  assert.equal(entry,poll);
  finishRoutes();
  assert.equal(await entry,true);
  assert.equal(await view.refresh(),true);
  assert.equal(reads,1);
});

test('a failed preparation can be retried before the map is revealed',async()=>{
  let attempts=0;
  const view=new OperatingEnvironment({globe:()=>({showVertiports:async()=>{},showRoutes:async()=>{}}),
    readRevision:async()=>({revision:'seoul'}),read:async()=>{
      if(++attempts===1)throw new Error('offline');
      return {revision:'seoul',vertiports:[],network:{}};
    }});
  assert.equal(await view.refresh(),false);
  assert.equal(await view.refresh(),true);
});

test('a fresh map uses the revision bundled with the environment and only polls once it has one',async()=>{
  const calls=[];
  const view=new OperatingEnvironment({
    globe:()=>({showVertiports:async()=>calls.push('ports'),showRoutes:async()=>calls.push('routes')}),
    read:async()=>{calls.push('environment');return {revision:'r1',source:'scenario'};},
    readRevision:async()=>{calls.push('stamp');return {revision:'r1'};},
  });
  assert.equal(await view.refresh(),true);
  assert.deepEqual(calls,['environment','ports','routes']);
  assert.equal(await view.refresh(),true);
  assert.deepEqual(calls,['environment','ports','routes','stamp']);
});

test('the first DEM lookup and deck survey overlap, but the route is not committed until deck placement',async()=>{
 let finishDeck;const calls=[],heights=Promise.resolve([32]),node={id:'site',longitude:126.9,latitude:37.5};
 const globe={showVertiports(){calls.push('place');return new Promise(resolve=>{finishDeck=resolve;});},
   prepareRouteHeights(network){calls.push('measure');assert.equal(network.nodes[0],node);return heights;},
   showRoutes(network,segments,ticket){assert.equal(ticket,heights);calls.push('route');}};
 const view=new OperatingEnvironment({globe:()=>globe,read:async()=>({network:{nodes:[node]},revision:'map'})});
 const inflight=view.refresh();
 await Promise.resolve();assert.deepEqual(calls,['place','measure']);assert.equal(view.revision,null);
 finishDeck();assert.equal(await inflight,true);assert.deepEqual(calls,['place','measure','route']);
});

test('an initial scenario prepares both editors with independent records without requesting or repainting the map',async()=>{
 const {SimulationPanel}=await import('../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js');
 const {RoutePanel}=await import('../../../solutions/aam/integrated_operations/ui/planning/route_panel.js');
 const calls=[];
 const ports=new SimulationPanel({api:{list:()=>calls.push('list')},onShow:()=>calls.push('show')});
 const routes=new RoutePanel({api:{network:()=>calls.push('read')},onNetwork:()=>calls.push('draw')});
 const value={source:'scenario',revision:'a',vertiports:[{id:'A',layout:{name:'saved'}}],
   network:{fatos:[],nodes:[{id:'n',latitude:12}],links:[]},segments:[]};
 const view=new OperatingEnvironment({globe:()=>({showVertiports:()=>calls.push('decks'),showRoutes:()=>calls.push('routes')}),
   read:async()=>value,readRevision:async()=>({revision:'b'})});
 assert.equal(view.prepareEditors(ports,routes),false);
 assert.equal(await view.refresh(),true);
 assert.equal(view.prepareEditors(ports,routes),true);
 assert.deepEqual(calls,['decks','routes']);
 assert.deepEqual(ports.records,value.vertiports);assert.deepEqual(routes.network,value.network);
 ports.records[0].layout.name='edit';routes.network.nodes[0].latitude=55;
 assert.equal(value.vertiports[0].layout.name,'saved');assert.equal(value.network.nodes[0].latitude,12);
 value.source='physical';value.revision='b';
 assert.equal(await view.refresh(),true);
 assert.equal(view.prepareEditors(ports,routes),false,'never put a physical report into the saved simulation editor');
 assert.equal(ports.records[0].layout.name,'edit');assert.equal(routes.network.nodes[0].latitude,55);
 view.close();assert.equal(view.prepareEditors(ports,routes),false);
});
