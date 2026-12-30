import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {registerHooks} from 'node:module';

registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {KINDS,creditWord,fullName,kindOf,modelName}=await import('../../../solutions/cinema/studio/ui/model_names.js');
const {CONCEPT_AIRCRAFT}=await import('../../../platform/web/domains/concept_aircraft.js');
const {PLACES,placeOf,placeSettings}=await import('../../../solutions/cinema/studio/ui/places.js');

const root=new URL('../../../',import.meta.url),read=path=>fs.readFileSync(new URL(path,root),'utf8');
const assets=JSON.parse(read('models/visual_assets/gallery_index.json')).assets;

test('every model has a name of its own, short enough for its tile',()=>{
  const names=assets.map(modelName);
  assert.equal(new Set(names).size,names.length);
  for(const name of names)assert.ok(name&&name.length<=20,name);
});
test('a concept aircraft has one name in all pages, in both languages',()=>{
  const english=JSON.parse(read('platform/web/language/en/v3_cinema.json'));
  for(const [id,[ko,en]] of Object.entries(CONCEPT_AIRCRAFT)){assert.equal(modelName({id}),ko);assert.equal(english[ko],en);}
});
test('a satellite goes by its short name and keeps the whole one',()=>{
  const asset={group:'satellite',title:'Quick Scatterometer (QuikSCAT)'};
  assert.equal(modelName(asset),'QuikSCAT');assert.equal(fullName(asset),'Quick Scatterometer (QuikSCAT)');
});
test('every model stands under a kind of the list and has a short credit',()=>{
  for(const asset of assets){
    assert.ok(KINDS.some(kind=>kind.id===kindOf(asset.group)));
    assert.ok(creditWord(asset.rights?.credit).length<=32,asset.rights?.credit);
  }
});
test('every place has a picture, and what it sets is that place again',()=>{
  for(const place of PLACES){
    assert.ok(fs.statSync(new URL(`solutions/cinema/studio/ui/places/${place.picture??place.id}.jpg`,root)).size>1000,place.id);
    assert.equal(placeOf(placeSettings(place.id,{})),place.id);
    // The picture of a plain ground shows the light of the studio, also after a night in the hangar.
    if(['white','black','clear'].includes(place.id)){
      assert.equal(placeSettings(place.id,placeSettings('hangar_night',{})).look,'studio');
      assert.equal(placeSettings(place.id,{landscape:'studio',background:'look',look:'sunset'}).look,undefined);
    }
  }
});
test('the page speaks English for each of its Korean words',()=>{
  const files=['model_gallery_studio','scene_panel','capture_strip','model_list','model_names','places'].map(name=>`solutions/cinema/studio/ui/${name}.js`);
  const known=new Set();
  for(const name of fs.readdirSync(new URL('platform/web/language/en/',root)))for(const key of Object.keys(JSON.parse(read(`platform/web/language/en/${name}`))))known.add(key);
  const missing=new Set();
  for(const file of files)for(const [,words] of read(file).replace(/^\s*\/\/.*$/gm,'').matchAll(/'([^'\n]*[가-힣][^'\n]*)'/g))if(!known.has(words.trim()))missing.add(words);
  assert.deepEqual([...missing].filter(words=>!/계열|위성|^ 자체 제작$/.test(words)),[]);
});
