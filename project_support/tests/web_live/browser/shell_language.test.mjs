// The outside of the workspaces (home, sidebar, bars) speaks the home's language, and the app's one tooltip.
// 2026-11-27 user request: "한영 전환은 잘 되는지 … 개조식 단어로 잘 되어있는가".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {homeCardText,homeWords,shellWords} from '../../../../user_application/web/shell/home_language.js';
import {tipPlacement,tipWorthShowing} from '../../../../user_application/web/shell/tooltip.js';

const solutionsRoot=new URL('../../../../user_application/solutions/',import.meta.url);
function specs(){
  const found=[];
  for(const domain of readdirSync(solutionsRoot)){
    const folder=new URL(`${domain}/`,solutionsRoot);
    if(domain==='mumt'||domain==='modules'||!statSync(folder).isDirectory())continue;
    for(const id of readdirSync(folder)){
      // The registry names a solution by its folder; the catalogue the page gets carries both.
      try{found.push({...JSON.parse(readFileSync(new URL(`${id}/solution.json`,folder),'utf8')),id,domain});}catch{/* not a solution folder */}
    }
  }
  return found;
}
const items=solution=>(solution.stages??[]).flatMap(stage=>stage.items??[]);
const hangul=/[가-힣]/;

test('every solution and studio of UAM, drone, satellite and the library has an English name on the home and the sidebar',()=>{
  const missing=[];
  for(const solution of specs()){
    if(hangul.test(homeCardText('en',solution)[0]))missing.push(`${solution.domain}/${solution.id}`);
    for(const item of items(solution))if(hangul.test(homeCardText('en',solution,item)[0]))missing.push(`${solution.domain}/${solution.id}/${item.id}`);
  }
  assert.deepEqual(missing,[],'add these to englishCards in shell/home_language.js');
});

test('home cards say what a solution is in a short noun phrase, not a sentence',()=>{
  const sentences=[],dots=[];
  for(const solution of specs()){
    for(const source of [solution,...items(solution)]){
      for(const text of [source.line,source.use_now])if(text&&/(니다|세요|십시오)\.?$/.test(text.trim()))sentences.push(text);
      // No middle dots between words (user request: "단어 사이 중간점 찍지 말아줘, 너무 AI 같아").
      for(const text of [source.label,source.line,source.use_now,source.time])if(text&&/[·ㆍ•]/.test(text))dots.push(text);
    }
  }
  assert.deepEqual(sentences,[]);assert.deepEqual(dots,[]);
});

test('the shell has the same words in both languages, and Korean ones are not sentences',()=>{
  assert.deepEqual(Object.keys(shellWords.en).sort(),Object.keys(shellWords.ko).sort());
  assert.deepEqual(Object.keys(homeWords.en).sort(),Object.keys(homeWords.ko).sort());
  for(const words of [shellWords.ko,homeWords.ko]){
    for(const [key,value] of Object.entries(words)){
      const text=typeof value==='function'?value('X'):typeof value==='string'?value:'';
      assert.doesNotMatch(text,/(니다|세요|십시오)[.!]?(\s|$)/,key);
      assert.doesNotMatch(text,/[·ㆍ•]/,key);
    }
  }
  assert.equal(shellWords.en.loading('VertiSim'),'Preparing VertiSim');
  assert.equal(shellWords.ko.loading('VertiSim'),'VertiSim 준비 중');
});

test('the sidebar and the studio frame take their names from the home language',()=>{
  const read=name=>readFileSync(new URL(`../../../../user_application/web/shell/${name}`,import.meta.url),'utf8');
  const sidebar=read('app_sidebar.js'),frame=read('studio_shell.js'),home=read('home_screen.js');
  assert.match(sidebar,/addEventListener\(LANGUAGE_EVENT,this\.languageListener\)/);
  assert.match(sidebar,/rowsSignature\(domain,groups,this\.language\)/,'rows are made again in the new language');
  assert.match(frame,/addEventListener\?\.\(LANGUAGE_EVENT,this\.languageChanged\)/);
  assert.match(home,/new Event\(LANGUAGE_EVENT,\{detail:\{language:this\.language\}\}\)/,'the home says when its language changes');
});

test('the tooltip stands under its element, above when there is no room, and beside the pointer for a wide one',()=>{
  const viewport={width:1440,height:900},size={width:100,height:28};
  assert.deepEqual(tipPlacement({left:700,top:10,bottom:38,width:28,height:28},size,viewport),{x:664,y:46,side:'below'});
  assert.deepEqual(tipPlacement({left:700,top:860,bottom:888,width:28,height:28},size,viewport),{x:664,y:824,side:'above'});
  assert.equal(tipPlacement({left:1420,top:10,bottom:38,width:28,height:28},size,viewport).x,1332,'kept inside the right edge');
  assert.equal(tipPlacement({left:-10,top:10,bottom:38,width:28,height:28},size,viewport).x,8,'kept inside the left edge');
  const row={left:0,top:300,bottom:340,width:900,height:40};
  assert.deepEqual(tipPlacement(row,size,viewport,{x:500,y:320}),{x:450,y:338,side:'below'});
});

test('a title that only repeats the words in sight is not shown again',()=>{
  const plain={textContent:'VertiSim',scrollWidth:80,clientWidth:80,querySelectorAll:()=>[]};
  assert.equal(tipWorthShowing('VertiSim',plain),false);
  assert.equal(tipWorthShowing('VertiSim',{...plain,scrollWidth:140}),true,'cut short: the tip gives the whole name');
  assert.equal(tipWorthShowing('저장',{...plain,textContent:''}),true,'an icon button');
  assert.equal(tipWorthShowing('',plain),false);
});
