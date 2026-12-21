import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {PsuPanel} from '../../../solutions/aam/integrated_operations/ui/operations/psu_panel.js';
import {OperationsSession, roleCard} from '../../../solutions/aam/integrated_operations/ui/operations/operations_session.js';
import {StakeholderPanel} from '../../../solutions/aam/integrated_operations/ui/operations/stakeholder_panel.js';
const request={id:'r1',facility_id:'VP1',kind:'arrival',callsign:'DEMO 101',version:1,state:'pending',created_at:1000,note:'<script>test</script>',author:'pilot'};
function harness(){
  const document={...fakeDocument,body:new FakeElement('body')},calls=[];
  const session={data:{room_id:'room',facilities:{VP1:'여의도'},participants:[],requests:[structuredClone(request)],history:[],server_time:1000},online:true,member:{role:'psu',name:'PSU'},subscribe:()=>()=>{},action:(...args)=>calls.push(args)};
  const panel=new PsuPanel({document,session}),body=new FakeElement('div');panel.render(body);return {panel,session,body,document,calls};
}
test('PSU role mounts a real view and other role deactivates it',()=>{
  let rendered=0,deactivated=0;const panel=new StakeholderPanel({document:fakeDocument,psuPanel:{render:()=>rendered++,deactivate:()=>deactivated++}}),body=new FakeElement('div');
  panel.render(body);body.querySelector('#stakeholder-tab-psu').click();assert.equal(rendered,1);assert.equal(body.querySelector('#stakeholder-state'),null);
  body.querySelector('#stakeholder-tab-pilot').click();assert.ok(deactivated>=2);
});
test('PSU always opens the monitor without a request editor even for the PSU member',()=>{
  const {panel,calls,document,body}=harness();panel.open();
  assert.equal(panel.monitor.node.hidden,false);assert.equal(panel.liveHost.hidden,true);
  assert.doesNotMatch(body.textContent+panel.console.textContent,/연습|예시|DEMO 101/);
  assert.equal(panel.console.querySelector('textarea'),null);
  panel.detailTab.click();assert.equal(panel.liveHost.hidden,false);panel.liveTab.click();
  panel.foldButton.click();assert.equal(panel.body.inert,true);panel.foldButton.click();assert.equal(panel.body.hidden,false);
  assert.deepEqual(calls,[]);
  panel.close();assert.equal(document.body.getAttribute('data-psu-console'),null);panel.destroy();
});
test('closing and reopening ignores pending reads and folding stops polling',async()=>{
  const pending=[],document={...fakeDocument,body:new FakeElement('body')};
  const panel=new PsuPanel({document,api:{scenarioVertiports:()=>new Promise(resolve=>pending.push(resolve))}});
  panel.open();panel.close();assert.equal(panel.deckTimer,null);panel.open();
  pending[1]({time_s:42,traffic:[]});await Promise.resolve();
  pending[0]({time_s:99,traffic:[]});await Promise.resolve();
  assert.equal(panel.decks.time_s,42);
  panel.foldButton.click();assert.equal(panel.deckTimer,null);
  panel.foldButton.click();assert.equal(pending.length,3);panel.destroy();
});
test('active schedule stops refreshing when switching to the region',()=>{
  const {panel}=harness();panel.api.vertiportSchedule=async()=>({movements:[]});
  panel.open();panel.openDeck('VP1');assert.ok(panel.operations.scheduleTimer);
  panel.liveTab.click();assert.equal(panel.operations.scheduleTimer,null);
  panel.destroy();
});
const environment={source:'scenario',vertiports:[
  {id:'S1',name:'여의도',group:'수도권',latitude:37.52,longitude:126.92},
  {id:'S2',name:'잠실',group:'서울 도심',latitude:37.51,longitude:127.08},
  {id:'U1',name:'태화강역',group:'울산 실증',latitude:35.55,longitude:129.35},
  {id:'U2',name:'울산역',group:'울산',latitude:35.56,longitude:129.14}],
  network:{nodes:[{id:'s',latitude:37.52,longitude:126.92},{id:'u',latitude:35.56,longitude:129.14}],links:[]}};
function sample(){
  const traffic=[
    {aircraft_id:'A',flight_id:'FA',phase:'hold',destination:'S1',engine:'native',hold_seconds:94,latitude_deg:37.53,longitude_deg:126.95},
    {aircraft_id:'B',flight_id:'FB',phase:'gate_out',origin:'S2',destination:'U2',ground_waiting:true},
    {aircraft_id:'C',flight_id:'FC',phase:'cruise',destination:'U1',instruction:{action:'yield',traffic_id:'D',reason:'앞 기체 분리 확인'}},
    {aircraft_id:'D',flight_id:'FD',phase:'hold_return',destination:'U1',instruction:{action:'yield',clearance:'hold'}},
    {aircraft_id:'E',flight_id:'FE',phase:'gate_in',destination:'U2',ground_waiting:false,instruction:{action:'ground_wait'}},
    {aircraft_id:'F',flight_id:'FF',phase:'parked',origin:'S2',instruction:{action:'departure_wait',ready_s:220,reason:'출발 보류'}},
  ];
  return {source:'scenario',clock:'00:02:00',time_s:120,traffic,
    vertiports:environment.vertiports.map(p=>({vertiport_id:p.id,holding:0,standing:0,inbound:0})),
    arrivals:[
      {flight_id:'FA',aircraft_id:'A',phase:'hold',vertiport:'S1',fato:'F1',cleared_s:270,
       instruction:{clearance:'hold',clearance_reason:'앞 슬롯 대기',holding_slot:'H1',holding_target:[37.51,126.96,240]},
       arrival_forecast:{touchdown_soc_pct:19,reserve_soc_pct:20,expected_wait_s:77,order:2}},
      {flight_id:'FB',aircraft_id:'B',phase:'gate_out',vertiport:'U2',ground_waiting:true,
       instruction:{action:'ground_wait',reason:'교차 대기',blocked_by:['A'],wait_seconds:21}}]};
}
function areaPanel(){
  const document={...fakeDocument,body:new FakeElement('body')},calls=[];
  const panel=new PsuPanel({document,api:{environment:()=>environment},onFocus:r=>calls.push(r.aircraft_id)});
  panel.decks=sample();panel.open();return {panel,m:panel.monitor,calls};
}
test('one region dropdown aggregates site groups and changes chart, queues and approach scope together',()=>{
  const {panel,m}=areaPanel();
  assert.equal(panel.areaSelect.tagName,'SELECT');
  assert.deepEqual(panel.areaSelect.children.map(option=>option.textContent),['수도권 · 대기 3대','울산 · 대기 1대']);
  assert.equal(panel.areaSelect.value,'수도권');
  assert.equal(m.scope.children.length,3);
  assert.deepEqual(m.filters.map(f=>f.value.textContent),['3','1','2','0','1']);
  assert.ok(m.network.geometry.dx<20,'distant route nodes do not shrink the regional map');
  assert.equal(m.list.children.length,3,'a departure with an early landing reservation is counted once');
  m.list.children[0].click();assert.match(m.detail.textContent,/앞 슬롯 대기/);
  panel.areaSelect.value='울산';panel.areaSelect.onchange();
  assert.equal(m.detail.hidden,true);assert.match(m.scope.textContent,/울산역/);assert.doesNotMatch(m.scope.textContent,/여의도/);
  assert.deepEqual(m.filters.map(f=>f.value.textContent),['3','1','0','1','1']);
  assert.match(m.list.textContent,/앞 기체 분리 확인/);assert.match(m.list.textContent,/접근 재개/);
  m.filters[1].control.click();assert.equal(m.list.children.length,1);
  panel.update();assert.equal(panel.areaSelect.value,'울산','a busier region does not take focus');
  panel.detailTab.click();
  assert.deepEqual(panel.operations.arrivals().map(r=>r.flight_id),['FB']);
  assert.doesNotMatch(panel.operations.deckList.textContent,/여의도/);
  panel.openDeck('U2');panel.areaSelect.value='수도권';panel.areaSelect.onchange();
  assert.equal(panel.deckId,null);assert.equal(panel.operations.mode,'flow');
  assert.deepEqual(panel.operations.arrivals().map(r=>r.flight_id),['FA']);
  panel.destroy();
});
test('reported holds, actual ground stops, future estimates and selected tracks have separate semantics',()=>{
  const {panel,m,calls}=areaPanel(),first=m.list.children[0];
  first.click();panel.update();assert.equal(m.list.children[0],first);
  assert.match(m.detail.textContent,/누적 체공 94초/);assert.match(m.detail.textContent,/예상 추가 대기 1분 17초/);
  assert.match(m.detail.textContent,/예비 잔량/);assert.match(m.detail.textContent,/H1/);
  assert.ok(m.network.svg.querySelector('.psu-map-target'));
  m.detail.querySelector('[data-psu-action=track]').click();assert.deepEqual(calls,['A']);
  m.detail.querySelector('[data-psu-action=arrival]').click();assert.equal(panel.operations.selected,'FA');
  assert.equal(panel.deckId,'S1');panel.liveTab.click();
  m.filters[2].control.click();assert.equal(m.list.children.length,2);
  m.list.children[0].click();assert.match(m.detail.textContent,/통과 대기 기체 A/);
  m.scope.value='S2';m.scope.onchange();assert.equal(m.status.byId.get('S2').ground,2);
  m.search.value='FB';m.search.oninput();assert.equal(m.list.children.length,1);
  m.list.children[0].click();panel.decksError='수신 지연';panel.update();
  assert.equal(m.detail.querySelector('[data-psu-action=track]').disabled,true);
  panel.decks=sample();panel.decks.traffic.splice(1,1);panel.decks.arrivals.pop();panel.update();
  assert.equal(m.detail.hidden,true);assert.match(m.notice.textContent,/목록에서/);
  panel.destroy();
});
test('a legacy feed and a reset never imply full ground coverage or mix physical and local sites',async()=>{
  const {panel,m}=areaPanel();
  delete panel.decks.traffic;panel.update();assert.match(m.notice.textContent,/접근 접수편만/);
  m.list.children[0].click();
  panel.api.scenarioVertiports=async()=>({source:'physical',clock:'00:00:03',time_s:3,traffic:[],vertiports:[]});
  await panel.readDecks();assert.equal(m.selected,null);assert.equal(m.status.ports.length,0);
  panel.api.scenarioVertiports=async()=>null;await panel.readDecks();
  assert.equal(m.filters[1].value.textContent,'—');assert.equal(m.detail.hidden,true);
  panel.destroy();
});
test('session rejects an older revision of the same room',async()=>{
  const session=new OperationsSession({fetch:async()=>({ok:true,json:async()=>({room_id:'r',revision:1,requests:[]})})});
  session.data={room_id:'r',revision:2,requests:[request]};await session.refresh();assert.equal(session.data.revision,2);session.destroy();
});
test('session handles expiry without retrying a mutation or keeping a fake live role',async()=>{
  let posts=0;const session=new OperationsSession({fetch:async(_url,options)=>{if(options.method==='POST')posts++;return {ok:false,status:401,json:async()=>({message:'expired'})};}});
  session.token='old';session.member={role:'psu'};session.online=true;await session.action('/examples');assert.equal(posts,1);assert.equal(session.token,null);assert.equal(session.member,null);assert.equal(session.online,false);session.destroy();
});
test('session ignores snapshot arriving after destroy',async()=>{
  let resolve;const session=new OperationsSession({fetch:()=>new Promise(r=>resolve=r)});const pending=session.refresh();session.destroy();resolve({ok:true,json:async()=>({member:{role:'psu'}})});await pending;assert.equal(session.data,null);
});

test('the practice card explains nothing: it says only what it alone knows', () => {
  const card = state => {
    const session = {start() {}, join() {}, leave() {}, mutating: false, ...state};
    const {node} = roleCard(fakeDocument, session, 'vertiport', () => 'VP001');
    const note = node.querySelector('.ops-note');
    return {node, note, text: (note.textContent || '').trim()};
  };
  const room = {room_id: 'r1', facilities: {VP001: '여의도'}, participants: []};

  // Connected and not sitting down yet: the button above already says what to
  // do, so nothing is said underneath it.
  const idle = card({online: true, error: null, member: null, data: room});
  assert.equal(idle.text, '');
  assert.equal(idle.note.hidden, true);
  assert.equal(idle.node.querySelectorAll('.ops-note').length, 1, 'and there is no second note');

  // The three things the card alone knows still reach the operator.
  assert.equal(card({online: false, error: null, member: null, data: null}).text, '공유 서버 연결 중…');
  const failed = card({online: true, error: '공유 서버가 응답하지 않습니다.', member: null, data: room});
  assert.equal(failed.text, '공유 서버가 응답하지 않습니다.');
  assert.equal(failed.note.dataset.state, 'warning', 'and a failure reads as one');
  assert.equal(card({online: true, error: null, data: room,
    member: {name: '홍길동', role: 'vertiport', facility_id: 'VP001'}}).text, '홍길동 / 여의도');

  // The room id is still there for anyone diagnosing a shared session, just not
  // taking up a line of the card.
  assert.equal(idle.note.title, 'ROOM r1');
});
