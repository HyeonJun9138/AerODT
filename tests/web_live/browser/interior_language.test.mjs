import {browserResourceFile} from './web_resource_paths.mjs';
// The inside of a workspace follows the home's language through a phrasebook (shell/interior_language.js).
// 2026-11-28 user request: English for the studio interiors.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {Phrasebook,dictionaryFiles,laterFiles,languageDomain} from '../../../platform/web/shell/interior_language.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=path=>readFileSync(browserResourceFile('/static/'+ path),'utf8');
const hangul=/[가-힣]/;

test('a phrase is said as written, and Korean the book does not hold stays as it is',()=>{
  const book=new Phrasebook({'수요':'Demand','생성 요약':'Summary'});
  assert.equal(book.translate('수요'),'Demand');
  assert.equal(book.translate('  생성 요약 '),'  Summary ');
  assert.equal(book.translate('모르는 말'),'모르는 말');
  assert.deepEqual([...book.misses],['모르는 말']);
  assert.equal(book.translate('FATO 2'),'FATO 2','text without Korean is never touched');
});

test('numbers are put back where the phrase has holes, in the order English needs',()=>{
  const book=new Phrasebook({'버티포트 {}곳 선택':'{} vertiports selected','출발 {}%, 도착 {}%':'Departures {}%, arrivals {}%',
    '{} 중 {}번째':'{2} of {1}','버티포트 2곳 이상':'At least 2 vertiports'});
  assert.equal(book.translate('버티포트 3곳 선택'),'3 vertiports selected');
  assert.equal(book.translate('출발 40%, 도착 60.5%'),'Departures 40%, arrivals 60.5%');
  assert.equal(book.translate('12 중 3번째'),'3 of 12');
  assert.equal(book.translate('버티포트 2곳 이상'),'At least 2 vertiports');
  assert.equal(book.translate('사각 1,002칸'),'사각 1,002칸','an unknown phrase with numbers stays whole');
});

test('a hole takes a name too, and says it in English when the book knows it',()=>{
  const book=new Phrasebook({'{} 열기 실패':'Could not open {}','{} 닫기':'Close {}','시나리오':'Scenario','{}개':'{} items'});
  assert.equal(book.translate('KP-2A 열기 실패'),'Could not open KP-2A');
  assert.equal(book.translate('시나리오 닫기'),'Close Scenario');
  assert.equal(book.translate('여의도 닫기'),'Close 여의도','a name the book does not know is kept');
  assert.equal(book.translate('3개'),'3 items');
  const optional=new Phrasebook({'기록 {}건, 누락 {}건{}':'{} recorded, {} missing{}','확인 필요':'check needed'});
  assert.equal(optional.translate('기록 4건, 누락 1건'),'4 recorded, 1 missing','a hole the code left empty');
  assert.equal(optional.translate('기록 4건, 누락 1건, 확인 필요'),'4 recorded, 1 missing, check needed');
  assert.equal(book.translate('다른 문구 3개'),'다른 문구 3개','a short counter does not swallow another phrase');
  const short=new Phrasebook({'착륙 {}':'Landing {}','{}{}시간':'{}{} h'});
  assert.equal(short.translate('착륙 번호와 접근 간격'),'착륙 번호와 접근 간격','a template does not leave a phrase half in Korean');
  assert.equal(short.translate('착륙 B'),'Landing B');
  const counter=new Phrasebook({'{}시':'{}:00','{}개':'{} items','길이':'Length'});
  assert.equal(counter.translate('14시'),'14:00');
  assert.equal(counter.translate('고양시'),'고양시','a counter takes a number, never a word');
  const dotted=new Phrasebook({'{} · {}개 표본':'{} · {} samples','받음각':'Angle of attack'});
  assert.equal(dotted.translate('받음각 · 91개 표본'),'Angle of attack, 91 samples','English never shows a middle dot');
  assert.equal(short.translate('실제 남은 접지 시간'),'실제 남은 접지 시간','only a long phrase may leave a hole at its end empty');
});

test('text the code joins around a number is said when every part is known',()=>{
  const book=new Phrasebook({'석':'seats','분':'min','기지국':'Base stations','곳':'sites','선택':'selected'});
  assert.equal(book.translate('4석'),'4 seats');
  assert.equal(book.translate('5분'),'5 min');
  assert.equal(book.translate('기지국 3곳'),'Base stations 3 sites');
  assert.equal(book.translate('기지국 3곳 선택'),'기지국 3곳 선택','a part is a whole phrase of the book, never word by word');
  assert.equal(book.translate('모르는 3곳'),'모르는 3곳','one unknown part keeps the whole in Korean');
});

test('phrases joined by a comma, a colon or brackets are said one by one',()=>{
  const book=new Phrasebook({'연결 실패':'Link failed','재연결 중':'reconnecting','패드 관측 {}%':'Pad observed {}%','방금':'just now','출처':'Source'});
  assert.equal(book.translate('연결 실패, 재연결 중'),'Link failed, reconnecting');
  assert.equal(book.translate('패드 관측 26%, 방금'),'Pad observed 26%, just now');
  assert.equal(book.translate('출처: NASA'),'Source: NASA');
  assert.equal(book.translate('연결 실패 (여의도)'),'Link failed (여의도)','a name is kept');
  assert.equal(book.translate('연결 실패 (모르는 말)'),'연결 실패 (모르는 말)','never half English, half Korean');
  const grouped=new Phrasebook({'선택':'Select','끌어서 옮기기, 빈 곳을 끌면 화면 이동':'Drag to move, drag empty space to pan'});
  assert.equal(grouped.translate('선택 (V): 끌어서 옮기기, 빈 곳을 끌면 화면 이동'),'Select (V): Drag to move, drag empty space to pan',
    'the longest run of pieces the book knows is said as one');
  const tips=new Phrasebook({'시: 저장된 경계 기준':'City: from the saved boundary','동, 읍, 면, 리: 주변 지명 조회 결과':'District: from nearby place names',
    ', 잡음 {}%':', noise {}%','안개':'Fog'});
  assert.equal(tips.translate('서울\n시: 저장된 경계 기준\n동, 읍, 면, 리: 주변 지명 조회 결과'),
    '서울\nCity: from the saved boundary\nDistrict: from nearby place names','each line of a tooltip is its own phrase');
  assert.equal(tips.translate('안개, 잡음 12%'),'Fog, noise 12%','a fragment written with its comma is met without it');
});

test('a page loads the shared dictionaries and its own domain\'s, nothing of another domain',()=>{
  assert.equal(languageDomain('#/uam/design_analysis/psu'),'uam');
  assert.equal(languageDomain('#/satellite'),'satellite');
  assert.equal(languageDomain(''),'');
  const index=JSON.parse(read('language/index.json'));
  const uam=dictionaryFiles(index,'en','uam'),home=dictionaryFiles(index,'en','home');
  assert.ok(home.length>0&&home.every(file=>uam.includes(file)));
  assert.ok(uam.some(file=>file.includes('/uam_')));
  assert.ok(!uam.some(file=>file.includes('/satellite')));
  assert.ok(dictionaryFiles(index,'en','satellite').some(file=>file.includes('/satellite')));
  assert.deepEqual(dictionaryFiles(index,'ko','uam'),[]);
  // The other domains' come after, so a phrase that crosses domains is still said, in the page's own words first.
  const later=laterFiles(index,'en','uam');
  assert.ok(later.some(file=>file.includes('/satellite'))&&!later.some(file=>uam.includes(file)));
});

test('every dictionary is English only, keeps each phrase\'s holes and uses no middle dot',()=>{
  const index=JSON.parse(read('language/index.json'));
  const problems=[];let entries=0;
  const seen=new Map();
  for(const [group,files] of Object.entries(index.en))for(const file of files){
    const path=file.replace('/static/','');
    if(!existsSync(browserResourceFile('/static/'+ path))){problems.push(`${path}: missing file`);continue;}
    for(const [korean,english] of Object.entries(JSON.parse(read(path)))){
      entries+=1;
      const where=`${path}: ${korean}`;
      if(!hangul.test(korean))problems.push(`${where}: key without Korean`);
      if(typeof english!=='string'||!english.trim()){problems.push(`${where}: empty`);continue;}
      if(hangul.test(english))problems.push(`${where}: Korean left in "${english}"`);
      if(/ · |[a-z]·[A-Za-z]/.test(english))problems.push(`${where}: middle dot in "${english}"`);
      const holes=korean.split('{}').length-1,plain=english.split('{}').length-1;
      const numbered=[...new Set([...english.matchAll(/\{(\d+)\}/g)].map(match=>Number(match[1])))].sort((a,b)=>a-b);
      if(plain&&numbered.length)problems.push(`${where}: {} mixed with {n}`);
      else if(numbered.length?numbered.join()!==Array.from({length:holes},(_,i)=>i+1).join():plain!==holes)problems.push(`${where}: holes differ in "${english}"`);
      // One Korean phrase has one English in what a page loads together (the shared files and one domain's).
      const scope=group==='common'?'*':group,before=seen.get(korean);
      if(before&&(before.scope===scope||before.scope==='*'||scope==='*')&&before.english!==english)problems.push(`${where}: also "${before.english}" in ${before.path}`);
      if(!before)seen.set(korean,{scope,english,path});
    }
  }
  assert.deepEqual(problems.slice(0,30),[]);
  assert.ok(entries>4000,`the phrasebook holds the studios' text (${entries})`);
});

test('the layer is installed once for the page, follows the home\'s language and stays out of Korean pages',()=>{
  const html=read('index.html'),source=read('shell/interior_language.js');
  assert.match(html,/id="language-entry" src="\/static\/shell\/interior_language_entry\.js"/);
  assert.ok(html.indexOf('id="language-entry"')<html.indexOf('id="app-bootstrap"'),'before the app makes its first window');
  assert.match(read('shell/interior_language_entry.js'),/installInteriorLanguage\(\)/);
  assert.match(source,/addEventListener\(LANGUAGE_EVENT,follow\)/);
  assert.match(source,/state\.language==='en'\?start\(\):stop\(\)/);
  // Korean: no observer, no request. Both begin only in start().
  const start=source.slice(source.indexOf('const start=()=>'),source.indexOf('const stop=()=>'));
  assert.match(start,/new window\.MutationObserver/);assert.match(start,/load\(/);
  assert.equal(source.split('new window.MutationObserver').length,2);
  // What is heard is said in English too, but for the names by which window chrome finds its buttons.
  assert.match(source,/const ATTRIBUTES=\['title','placeholder','alt','label','aria-label'\];/);
  assert.match(source,/CODE_NAMES\.has\(now\)/);
  assert.match(read('window_workspace.js'),/button\[aria-label="조종사 컨트롤 닫기"\]/);
  // What a person typed or named is never rewritten.
  assert.match(source,/textarea,\[contenteditable\],\[translate="no"\],\[data-language="keep"\]/);
});

test('the UAM weather editor distinguishes display conditions and departure conditions in English',()=>{
 const book=new Phrasebook(JSON.parse(read('language/en/uam_integrated_operations.json')));
 for(const word of ['출발 기상','다음 비행에 반영','운항에 적용 중','비행에 반영됨','불어오는 방향','강수량 (비)','강수량 (눈)','기온','18 °C, 5.4 m/s, 비 17 mm/h','-5 °C, 0 m/s, 눈 1.8 mm/h']){
  assert.doesNotMatch(book.translate(word),hangul,word);
 }
});
