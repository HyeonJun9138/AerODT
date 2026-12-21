import test from 'node:test';
import assert from 'node:assert/strict';
import * as demand from '../../../solutions/aam/integrated_operations/ui/integrated_operations/integrated_demand.js';

const inputs={start:'06:30',end:'24:00',seed:'19',count:'16'};

test('capacity sends a percent without overriding it with a default flight count',()=>{
  const ask=count=>demand.buildDemandOverrides({...inputs,mode:'capacity',count});
  assert.deepEqual(ask('80'),{demand_mode:'capacity',capacity_pct:80,start_minutes:390,end_minutes:1440,seed:19});
  for(const val of ['','0','99.1','101'])assert.throws(()=>ask(val));
});

test('saved TrafficSim settings are preserved without custom demand overrides',()=>{
  assert.deepEqual(demand.buildDemandOverrides({mode:'saved'}),{});
});

test('conversion yields a rounded passenger target and preserves a midnight closing time',()=>{
  assert.deepEqual(demand.buildDemandOverrides({...inputs,mode:'conversion',baseline:'11234',conversion:'0.5'}),{
    demand_mode:'passengers',daily_passengers:56,start_minutes:390,end_minutes:1440,seed:19,
  });
});

test('direct demand accepts a zero passenger case and limits flight counts',()=>{
  assert.equal(demand.buildDemandOverrides({...inputs,mode:'passengers',count:'0'}).daily_passengers,0);
  assert.throws(()=>demand.buildDemandOverrides({...inputs,mode:'flights',count:'16',limits:{daily_flights:15}}),/하루 운항 편수/);
});

test('custom demand validates closing time and conversion before it reaches the server',()=>{
  assert.throws(()=>demand.buildDemandOverrides({...inputs,mode:'flights',end:'06:59'}),/30분 이상/);
  assert.throws(()=>demand.buildDemandOverrides({...inputs,mode:'flights',end:'24:01'}),/운영 시간/);
  assert.throws(()=>demand.buildDemandOverrides({...inputs,mode:'conversion',baseline:'1000',conversion:'101'}),/전환율/);
});

test('port weight overrides retain a zero weight and do not coerce empty fields to zero',()=>{
  const values={...inputs,mode:'flights',weights:{seoul:'0',ulsan:'1.25'}};
  assert.deepEqual(demand.buildDemandOverrides(values).weights,{seoul:0,ulsan:1.25});
  assert.throws(()=>demand.buildDemandOverrides({...values,weights:{seoul:''}}),/수요 비중/);
});

test('optional reference weights average paired ratios for matching ports only',()=>{
  const answer={default_weight:100,vertiports:[
    {vertiport:'seoul',departure:50,arrival:100},
    {vertiport:'mineral',departure:150,arrival:50},
    {vertiport:'ulsan',departure:100,arrival:100,known:false},
  ]};
  assert.deepEqual(demand.legacyPortWeights(answer,['seoul','ulsan']),{seoul:0.75});
});
