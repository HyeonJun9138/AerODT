import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPlanRequest,runtimeAircraft} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/integrated_operations.js';
import {demandConnections,operatingArea} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/integrated_operations_map.js';

const inputs={route_study:'saved-route',rulebook:'saved-rules',start:'09:00',end:'00:00',count:'12',seed:'96'};

test('adopting a saved TrafficSim plan does not overwrite its timetable',()=>{
  assert.deepEqual(buildPlanRequest({...inputs,mode:'saved'}),{
    route_study:'saved-route',rulebook:'saved-rules',traffic:{},
  });
});

test('the prepared request uses the selected existing region for demand and flight planning',()=>{
  assert.deepEqual(buildPlanRequest({route_study:'existing',region:'ulsan',rulebook:'standard',traffic:{daily_flights:8}}),{
    route_study:'existing',region:'ulsan',rulebook:'standard',traffic:{daily_flights:8},
  });
});

test('the demand map combines both directions and keeps unreachable requests distinct',()=>{
  const lines=demandConnections([
    {origin:'A',destination:'B',requested:4,reachable:3},
    {origin:'B',destination:'A',requested:2,reachable:2},
  ]);
  assert.deepEqual(lines.map(({from,to,kept,count,volume})=>[from,to,kept,count,volume]),[
    ['A','B',true,5,1],['A','B',false,1,.2],
  ]);
});

test('the studio makes explicit flight and passenger overrides without losing the runway environment',()=>{
  assert.deepEqual(buildPlanRequest({...inputs,mode:'flights'}),{
    route_study:'saved-route',rulebook:'saved-rules',
    traffic:{demand_mode:'flights',daily_flights:12,start_minutes:540,end_minutes:1440,seed:96},
  });
  assert.equal(buildPlanRequest({...inputs,mode:'passengers'}).traffic.daily_passengers,12);
  assert.throws(()=>buildPlanRequest({...inputs,mode:'flights',end:'08:00'}),/운영 종료/);
  assert.throws(()=>buildPlanRequest({...inputs,mode:'flights',end:'09:29'}),/30분 이상/);
});

test('map aircraft use the native latitude, longitude, altitude and track',()=>{
  const [point]=runtimeAircraft([
    {aircraft_id:'VT-001',latitude_deg:37.41,longitude_deg:127.12,altitude_m:310,heading_deg:82,phase:'cruise'},
    {id:'not-located'},
  ]);
  assert.equal(point.id,'VT-001');
  assert.equal(point.latitude,37.41);
  assert.equal(point.longitude,127.12);
  assert.equal(point.altitude_m,310);
  assert.equal(point.heading,82);
  assert.equal(point.state,'cruise');
});

test('initial view includes each planned leg, leaving remote unused ports outside the framing',()=>{
  const origin={id:'A',latitude:37.5,longitude:127,fatos:[]};
  const destination={id:'B',latitude:37.6,longitude:127,fatos:[]};
  const bend={id:'turn',latitude:37.55,longitude:127.2};
  const remote={id:'far',latitude:35.4,longitude:129,fatos:[]};
  const network={vertiports:[origin,destination,remote],nodes:[bend],links:[]};
  const flights=[
    {aircraft_id:'VT-001',origin:'A',destination:'B',nodes:['turn']},
    {origin:'A',destination:'far'},
  ];
  assert.deepEqual(operatingArea(network,flights).nodes,[origin,destination,bend]);
  assert.equal(operatingArea(network,[]),network);
});
