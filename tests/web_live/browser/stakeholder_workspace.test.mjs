import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {PilotPanel} from '../../../solutions/aam/integrated_operations/ui/operations/pilot_panel.js';
import {VertiportPanel} from '../../../solutions/aam/integrated_operations/ui/operations/vertiport_panel.js';
import {PsuPanel} from '../../../solutions/aam/integrated_operations/ui/operations/psu_panel.js';
import {StakeholderPanel} from '../../../solutions/aam/integrated_operations/ui/operations/stakeholder_panel.js';

const documentOf=()=>({...fakeDocument,body:new FakeElement('body')});
const profile={values:{cruise_kt:100},fields:[{name:'cruise_kt',label:'순항 속도',unit:'kt',min:20,max:200,step:1}],phases:[]};
const flight=id=>({aircraft_id:id,flight_id:`F-${id}`,phase:'descent',origin:'V1',destination:'V2',altitude_m:250,speed_mps:30,
 clearance:{sequence:2},instruction:{clearance:'approach',reason:'분리 유지',traffic_id:'C',cpa_s:20,miss_m:100}});
const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
test('pilot has a top launch and compact summary; detailed controls only exist in the console',async()=>{
 const document=documentOf(),body=new FakeElement('div');let requests=0;
 const panel=new PilotPanel({document,api:{read:async()=>profile,operations:async()=>{requests++;return {clock:'07:00:00',state:'playing',aircraft:[flight('A'),flight('B')]};}}});
 await panel.render(body);await settle();
 assert.equal(body.children[0].children[0].className,'stakeholder-launch');
 assert.equal(body.querySelector('#pilot-fields'),null);assert.equal(body.querySelector('.po-traffic'),null);
 assert.match(body.textContent,/250/);assert.match(body.textContent,/접근 시작/);
 const selector=body.querySelector('select');selector.value='B';selector.onchange();
 const before=requests;panel.open();await settle();assert.equal(requests,before,'opening detail must reuse the same poll');
 assert.ok(panel.console.querySelector('#pilot-fields'));assert.ok(panel.console.querySelector('.po-traffic'));
 assert.equal(panel.console.querySelector('.po-selector').querySelector('select').value,'B');
 panel.set('cruise_kt','125');panel.fold();assert.equal(panel.consoleBody.hidden,true);assert.equal(panel.consoleBody.inert,true);
 panel.close();assert.equal(document.body.getAttribute('data-pilot-console'),null);
 panel.open();assert.equal(panel.console.querySelector('#pilot-cruise_kt').value,'125');
 panel.deactivate();assert.ok(panel.operations.timer,'open console keeps one live subscription');
 panel.close();assert.equal(panel.operations.timer,null);panel.destroy();
});

test('pilot drafts survive role remount and the console receives a late profile without reopening',async()=>{
 let resolve;const document=documentOf(),body=new FakeElement('div');
 const panel=new PilotPanel({document,api:{read:()=>new Promise(r=>resolve=r)}});
 panel.render(body);panel.open();panel.deactivate();resolve(profile);await panel.ready;
 assert.ok(panel.console.querySelector('#pilot-fields'));panel.set('cruise_kt','135');
 panel.close();await panel.render(new FakeElement('div'));
 panel.open();assert.equal(panel.console.querySelector('#pilot-cruise_kt').value,'135');panel.destroy();
});

test('a profile read that answers with nothing stops saying 불러오는 중',async()=>{
 let resolve;const document=documentOf(),host=new FakeElement('div');
 const panel=new PilotPanel({document,api:{read:()=>new Promise(r=>resolve=r)}});
 const ready=panel.renderWorkspace(host);
 assert.ok(host.querySelector('#pilot-loading'),'still asking');
 resolve(null);await ready;
 assert.equal(host.querySelector('#pilot-loading'),null,'the answer came, it was empty');
 assert.equal(host.querySelector('#pilot-empty').textContent,'운항 속도 수신 없음');
 assert.equal(host.querySelector('#pilot-fields'),null);
 panel.destroy();
});

test('the speed profile names its source and keeps what it does not take on hover',async()=>{
 const document=documentOf(),host=new FakeElement('div');
 const fields=[{...profile.fields[0],note:'회랑을 나는 속도입니다.'}];
 const panel=new PilotPanel({document,api:{read:async()=>({...profile,fields,source:'UAM 운항 속도',not_taken:'경로와 고도는 항로 설계를 따릅니다.'})}});
 await panel.renderWorkspace(host);
 assert.equal(host.querySelector('#pilot-source').textContent,'UAM 운항 속도');
 assert.match(host.querySelector('#pilot-source').getAttribute('title'),/항로 설계/);
 assert.equal(host.querySelector('#pilot-not-taken'),null,'no always-on sentence under it');
 // What a number is for is said on hover over its field, not in small print under it.
 const field=host.querySelector('.pilot-field');
 assert.equal(field.getAttribute('title'),'회랑을 나는 속도입니다.');
 assert.equal(host.querySelector('.pilot-hint'),null);
 assert.doesNotMatch(field.textContent,/니다/);
 panel.destroy();
});

const record={id:'V1',name:'여의도',layout:{frame:{latitude:37.5,longitude:127},platform:{corners_m:[[-30,-30],[30,-30],[30,30],[-30,30]]},
 fatos:[{id:'F1',role:'both',center_m:[0,20],radius_m:9}],gates:[{id:'G1',center_m:[0,-10],radius_m:5}],chargers:[],edges:[]}};
test('vertiport launch is first even when empty; schedule and layout move to detail',async()=>{
 const document=documentOf(),body=new FakeElement('div');let rows=[];
 const panel=new VertiportPanel({document,api:{list:async()=>({vertiports:rows})}});
 panel.render(body);await panel.ready;
 assert.equal(body.children[0].children[0].className,'stakeholder-launch');assert.equal(body.children[0].children[0].disabled,true);
 rows=[record];await panel.refresh();assert.equal(body.children[0].children[0].disabled,false);
 assert.equal(body.querySelector('.vp-board'),null);assert.equal(body.querySelector('svg'),null);
 panel.open();assert.ok(panel.console.querySelector('.vp-schedule'));assert.ok(panel.console.querySelector('svg'));
 assert.ok(panel.console.querySelector('.stakeholder-console-header'));assert.ok(panel.expandButton);
 panel.fold();assert.equal(panel.consoleBody.inert,true);panel.destroy();
});

test('PSU uses the same launch class and header contract',()=>{
 const document=documentOf(),session={subscribe:()=>()=>{},data:{requests:[],facilities:{},history:[]},online:false};
 const panel=new PsuPanel({document,session}),body=new FakeElement('div');panel.render(body);
 assert.equal(body.children[0].children[0].className,'stakeholder-launch');
 panel.open();assert.ok(panel.console.querySelector('.stakeholder-console-header'));panel.destroy();
});

test('leaving the sidebar detaches every summary, without closing the independent control panels',()=>{
 const calls=[];
 const role=name=>({deactivate:()=>calls.push(name),close:()=>calls.push(`close ${name}`)});
 const panel=new StakeholderPanel({document:documentOf(),pilotPanel:role('pilot'),vertiportPanel:role('vertiport'),psuPanel:role('psu')});
 panel.deactivate();assert.deepEqual(calls.sort(),['pilot','psu','vertiport']);
});

test('a role opens its detailed workspace directly and selectRole respects the held seat',()=>{
 const document=documentOf(),body=new FakeElement('div'),session={member:null,subscribe:()=>()=>{}};
 const mounts=[];
 const role=id=>({renderWorkspace:host=>{mounts.push(id);host.append(document.createElement('section'));},deactivate:()=>{}});
 const panel=new StakeholderPanel({document,domainOnly:'uam',hideRoleTabs:true,session,pilotPanel:role('pilot'),
   vertiportPanel:role('vertiport'),psuPanel:role('psu')});
 panel.render(body);
 assert.deepEqual(mounts,['pilot']);
 assert.equal(body.querySelector('.stakeholder-roles'),null,'context navigation owns the role list');
 assert.equal(body.querySelector('.stakeholder-launch'),null,'no intermediate Control Panel button');
 assert.equal(panel.selectRole('psu'),true);
 assert.deepEqual(mounts,['pilot','psu']);
 session.member={role:'psu',name:'관제자'};
 assert.equal(panel.selectRole('vertiport'),false);
 assert.equal(panel.role,'psu');
 assert.match(body.querySelector('#stakeholder-locked').textContent,/접속을 해제/);
 panel.deactivate();
});

test('pilot mounts one detailed reader in the role workspace, then releases it',async()=>{
 const document=documentOf(),host=new FakeElement('div');let requests=0;
 const panel=new PilotPanel({document,api:{read:async()=>profile,operations:async()=>{requests++;return {clock:'07:00:00',state:'playing',aircraft:[flight('A')]};}}});
 await panel.renderWorkspace(host);await settle();
 assert.equal(panel.console.parent,host);
 assert.equal(panel.console.getAttribute('data-embedded'),'true');
 assert.ok(host.querySelector('#pilot-fields'));
 assert.equal(host.querySelector('.stakeholder-launch'),null);
 assert.equal(document.body.getAttribute('data-pilot-console'),null);
 assert.equal(requests,1,'only the detail reader polls');
 panel.deactivate();
 assert.equal(panel.console,null);assert.equal(panel.operations.timer,null);
 panel.destroy();
});

test('vertiport and PSU details mount inside the role workspace without floating windows',async()=>{
 const document=documentOf(),portHost=new FakeElement('div'),psuHost=new FakeElement('div');
 const port=new VertiportPanel({document,api:{list:async()=>({vertiports:[record]})}});
 await port.renderWorkspace(portHost);
 assert.equal(port.console.parent,portHost);
 assert.equal(port.console.getAttribute('data-embedded'),'true');
 assert.ok(portHost.querySelector('.vp-schedule'));
 assert.ok(portHost.querySelector('select'),'facility selector stays on the detailed surface');
 assert.equal(portHost.querySelector('.stakeholder-launch'),null);
 port.deactivate();assert.equal(port.console,null);
 const session={subscribe:()=>()=>{},start:()=>{},data:{requests:[],facilities:{},history:[]},online:false};
 const psu=new PsuPanel({document,session});
 psu.renderWorkspace(psuHost);
 assert.equal(psu.console.parent,psuHost);
 assert.equal(psu.console.getAttribute('data-embedded'),'true');
 assert.ok(psuHost.querySelector('.psu-workspace-tabs'));
 assert.equal(psuHost.querySelector('.stakeholder-launch'),null);
 assert.equal(document.body.getAttribute('data-psu-console'),null);
 assert.equal(psu.monitor.node.hidden,false);
 assert.equal(psu.liveHost.hidden,true);
 psu.detailTab.click();assert.equal(psu.liveHost.hidden,false);
 psu.deactivate();assert.equal(psu.console,null);
 port.destroy();psu.destroy();
});
