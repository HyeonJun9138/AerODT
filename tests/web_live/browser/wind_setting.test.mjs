// One wind for 자유 비행, 동시 접속 비행, 계획 비행 and the departures (platform/web/wind_setting.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {START_WIND,WIND_FROM,WIND_STRENGTHS,windName,windOf,windOfVector,windRecord,windRow,windVector,windWords} from '../../../platform/web/wind_setting.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

test('every page that sets a wind has the one row, and none has a table of its own',()=>{
  const pages={'solutions/aam/flight_simulation/ui/drone_studio.js':1,'solutions/aam/flight_simulation/ui/mission/mission_page.js':1,
    'solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js':1};
  for(const path of Object.keys(pages)){
    const source=read(path);
    assert.match(source,/import \{[^}]*windRow[^}]*\} from '(?:\.\.\/)+platform\/web\/wind_setting\.js';/,path);
    assert.equal((source.match(/windRow\(\{/g)??[]).length,1,path+' builds it once');
    assert.doesNotMatch(source,/'북동풍'|'약풍'|'강풍'|WIND_SPEEDS/,path);
  }
});

test('until somebody chooses, an air taxi leaves in still air and a small drone in the wind of its field',()=>{
  assert.deepEqual(windOf({speed:null,from:null,kind:null},{aam:true}),{speed:0,from:270,kind:'steady'});
  assert.deepEqual(windOf({speed:null,from:null,kind:null},{aam:false}),{speed:3,from:270,kind:'steady'});
  assert.equal(START_WIND.aam,0);
  assert.deepEqual(windOf({speed:14,from:450,kind:'gust'},{max:12}),{speed:12,from:90,kind:'gust'},'as far as the page can fly it');
});

test('the words, the direction and the air\'s own velocity say the same wind',()=>{
  assert.equal(windWords({speed:0,from:90}),'무풍');assert.equal(windWords({speed:3,from:270}),'서풍 3 m/s');
  assert.equal(windWords({speed:3,from:270},'en'),'West wind 3 m/s');
  assert.equal(windName(350),'북풍');
  const {east,north}=windVector({speed:6,from:270});
  assert.ok(Math.abs(east-6)<1e-6&&Math.abs(north)<1e-6,'from the west, toward the east');
  assert.deepEqual(windOfVector({east,north}),{speed:6,from:270});
  assert.equal(windRecord({speed:0,from:270}),undefined,'a calm flight carries no weather');
  assert.equal(windRecord({speed:6,from:270}).wind_east_mps,6);
});

test('the row shows a wind and is told one: how strong, where from, as numbers, and nothing to choose in still air',()=>{
  const said=[],document=fakeDocument,setting=windRow({document,kinds:['steady','gust'],change:value=>said.push(value)});
  setting.paint({speed:6,from:270,kind:'gust'});
  const pressed=setting.strengths.filter(button=>button.getAttribute('aria-pressed')==='true').map(button=>button.textContent);
  assert.deepEqual(pressed,['보통']);assert.equal(setting.speed.value,'6');assert.equal(setting.bearing.value,'270');
  assert.equal(setting.kind.children[1].textContent,'돌풍, 최대 9 m/s');
  setting.strengths[3].onclick();setting.from.value='90';setting.from.onchange();setting.speed.value='7.5';setting.speed.onchange();
  setting.bearing.value='360';setting.bearing.onchange();setting.kind.value='steady';setting.kind.onchange();
  assert.deepEqual(said,[{speed:9},{from:90},{speed:7.5},{from:0},{kind:'steady'}]);
  // What is no number, or more than the page can fly, is not a choice: the shown wind stands again.
  setting.speed.value='99';setting.speed.onchange();
  assert.equal(said.length,5);assert.equal(setting.speed.value,'6');
  setting.paint({speed:0,from:270});
  assert.ok(setting.from.disabled&&setting.bearing.disabled&&!setting.speed.disabled);
  setting.paint({speed:3,from:200});
  assert.equal(setting.from.value,'200');assert.ok(setting.from.children.some(option=>option.textContent==='남풍 200°'),'a direction between the eight is written out');
  setting.paint({speed:3,from:90},{held:true,why:'비행 중'});
  assert.ok(setting.strengths.every(button=>button.disabled));assert.ok(setting.row.textContent.includes('비행 중'),'and says why');
  assert.equal(WIND_STRENGTHS.length,4);assert.equal(WIND_FROM.length,8);
  // The same words on every page also in English: the row says them itself, and the page's translator leaves it alone.
  setting.paint({speed:6,from:270,kind:'gust'});setting.setLanguage('en');
  assert.deepEqual(setting.strengths.map(button=>button.textContent),['Calm','Light','Moderate','Strong']);
  assert.equal(setting.strengths[2].getAttribute('title'),'Moderate, 6 m/s');assert.equal(setting.kind.children[1].textContent,'Gusts, up to 9 m/s');
  assert.equal(setting.row.getAttribute('data-language'),'keep');assert.equal(setting.strengths[2].getAttribute('aria-pressed'),'true');
});

test('a 12 m/s departure stays inside the native limit even on oblique headings',()=>{
  for(let from=0;from<360;from++){
    const w=windRecord({speed:12,from});
    assert.ok(Math.abs(Math.hypot(w.wind_east_mps,w.wind_north_mps)-12)<1e-11, String(from));
  }
});
