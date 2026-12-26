// 학습 현황: the models the drone reality view answers with, as their registries record them. The six-lens traffic
// detector the server uses (GET /api/v1/drone/urban/detectors), every installed version beside it, how well it reads
// the way vehicles face, and the completion of photographed surfaces in the 3D scene.
import {readStoredTheme,resolveTheme} from '../../../../../platform/web/design_system/theme.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
joinWorkspace();
document.documentElement.dataset.theme=resolveTheme({stored:readStoredTheme(),prefersLight:matchMedia('(prefers-color-scheme: light)').matches});
const el=id=>document.getElementById(id);
const percent=n=>Number.isFinite(n)?(100*n).toFixed(1)+'%':'—';
const count=n=>Number.isFinite(n)?n.toLocaleString('ko-KR'):'—';
const KINDS=[['1','보행자'],['15','어린이'],['2','승용차'],['11','승합차'],['12','버스'],['9','자전거'],['10','킥보드'],
  ['3','새'],['13','드론'],['4','나무']];
const RANGES=['0-10','10-20','20-30','30-45','45-64'];
const GROUPS={person:['1','15'],vehicle:['2','11','12'],rider:['9','10'],bird:['3'],drone:['13']};

function row(values,head=false){
  const tr=document.createElement('tr');
  values.forEach((value,index)=>{
    const cell=document.createElement(head&&index===0?'th':'td');
    if(value instanceof Node)cell.append(value);else cell.textContent=value;
    tr.append(cell);
  });
  return tr;
}
function facts(list){
  return list.map(([name,value])=>{
    const item=document.createElement('div'),term=document.createElement('dt'),detail=document.createElement('dd');
    term.textContent=name;detail.textContent=value;item.append(term,detail);return item;
  });
}
const built=iso=>iso?new Date(iso).toLocaleString('ko-KR',{dateStyle:'medium',timeStyle:'short'}):'—';
// The recall of a group of kinds over all its test objects together.
function groupRecall(test,labels){
  let truth=0,found=0;
  for(const label of labels){const t=test?.[label];if(t?.truth){truth+=t.truth;found+=t.truth*t.recall;}}
  return truth?found/truth:NaN;
}
function inUse(){
  const chip=document.createElement('span');
  chip.className='adt-chip';chip.dataset.tone='ok';chip.textContent='사용 중';
  return chip;
}

async function showDetectors(){
  const state=el('detector-state');
  try{
    const response=await fetch('/api/v1/drone/urban/detectors',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('HTTP '+response.status);
    const {active,detectors}=await response.json();
    const current=detectors.find(d=>d.name===active);
    if(!current){state.textContent='설치된 인식 모델 없음';return;}
    state.hidden=true;
    const name=d=>'v'+d.version;
    // The recipe names the weights it went on from in a sentence; the page names the version.
    const parent=current.continued_from?.match(/wide_traffic_v(\d+)/)?.[1];
    const split={'Camera positions on separate road sections with buffers between them':'학습과 떨어진 도로 구간',
      'Contiguous disjoint route segments with gaps':'학습과 떨어진 경로 구간'}[current.split];
    el('detector-facts').replaceChildren(...facts([
      ['사용 중',name(current)],['만든 시각',built(current.built)],
      ['학습 사진',count(current.train_images)+'장'],['검증 사진',count(current.validation_images)+'장'],
      ['시험 사진',count(current.test_images)+'장'],['학습 단계',count(current.steps)],
      ['이어 학습',parent?'v'+parent+' 가중치에서':current.continued_from?'이전 가중치에서':'처음부터'],
      ...(split?[['시험 구간',split]]:[]),
      // From this height up the server answers with the high-altitude graph (this version's own, or an older one),
      // and the heights it was trained on when it was trained for them.
      ...(current.high_altitude?[[current.high_altitude.minimum_height_m+' m 이상',
        'v'+(current.high_altitude.graph?.match(/_v(\d+)/)?.[1]??current.version)+' 그래프'+
        (current.high_altitude.heights_m?', '+current.high_altitude.heights_m.join('~')+' m 학습':'')]]:[])]));
    el('detector-facts').hidden=false;
    el('detector-rows').replaceChildren(...KINDS.filter(([label])=>current.test[label]).map(([label,kind])=>{
      const t=current.test[label];
      return row([kind,count(t.truth),percent(t.precision),percent(t.recall),percent(t.average_precision),
        ...RANGES.map(range=>percent(t.by_range_m?.[range]?.recall))],true);
    }));
    el('detector-classes').hidden=false;
    // The newest four versions; an older one that repeats the newer one before it (same photographs and steps) is
    // left out.
    const distinct=detectors.filter((d,i)=>{
      const newer=detectors[i-1];
      return !newer||!['train_images','test_images','steps'].every(key=>d[key]===newer[key]);
    });
    el('version-rows').replaceChildren(...distinct.slice(0,4).map(d=>{
      const label=document.createElement('span');label.textContent=name(d);
      const cell=d.active?(()=>{const box=document.createElement('span');box.className='urban-report__version';box.append(label,inUse());return box;})():label;
      return row([cell,built(d.built),count(d.train_images),count(d.test_images),count(d.steps),
        ...Object.values(GROUPS).map(labels=>percent(groupRecall(d.test,labels)))],true);
    }));
    el('versions').hidden=false;
    const heading=current.heading_test??{};
    el('heading-rows').replaceChildren(...[['2','승용차'],['11','승합차'],['12','버스']].filter(([label])=>heading[label]).map(([label,kind])=>{
      const h=heading[label];
      const degrees=n=>Number.isFinite(n)?n.toFixed(1)+'°':'—';
      return row([kind,count(h.matched),percent(h.reversed_fraction),degrees(h.nose_median_deg),degrees(h.axis_median_deg)],true);
    }));
    el('heading').hidden=!Object.keys(heading).length;
  }catch(error){state.textContent='인식 모델 정보 조회 실패, '+error.message;}
}

async function showMaterialScores(){
  const status=el('material-training');
  try{
    const response=await fetch('/visual-assets/environment/campus_material_completion.json',{cache:'no-cache'});
    if(!response.ok)throw Error('HTTP '+response.status);
    const {independent_test:test}=await response.json();
    const names={5:'건물',6:'지표',10:'도로'};
    el('material-rows').replaceChildren(...Object.entries(test.materials).map(([id,m])=>
      row([names[id]??id,count(m.samples),m.nearest.toFixed(2),m.inverse_distance.toFixed(2),m.learned.toFixed(2)],true)));
    el('material-scores').hidden=false;status.hidden=true;
  }catch(error){status.textContent='표면 보완 시험 결과 없음';status.title=error.message;}
}

void showDetectors();void showMaterialScores();
