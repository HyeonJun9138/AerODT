// The nameplate a UAM carries on the map: what it reads, how wide it is, and that it stands where a label stood.
import test from 'node:test';
import assert from 'node:assert/strict';
import {NameplateCollection, PLATE_HEIGHT, plateParts, statusTone} from '../../../visualization/web/entity_nameplates.js';
import {mapEntityLabel, UAM_STATUS_WORDS} from '../../../visualization/web/entity_labels.js';

class Collection {
  values = []; show = true;
  add(item) {this.values.push(item); return item;}
  remove(item) {this.values = this.values.filter(value => value !== item);}
}
const white = alpha => ({alpha, withAlpha: next => white(next)});
const C = {BillboardCollection: Collection, Cartesian2: class {constructor(x = 0, y = 0) {Object.assign(this, {x, y});}},
  Color: {WHITE: white(1)}};
const plates = () => new NameplateCollection(C, {document: null});

test('a plate reads the name and the status apart, and knows a status shown alone from a name', () => {
  assert.deepEqual(plateParts('UAM0069\n주기장 대기'), {name: 'UAM0069', status: '주기장 대기', owned: false});
  assert.deepEqual(plateParts('UAM0069'), {name: 'UAM0069', status: '', owned: false});
  assert.deepEqual(plateParts('지상 이동'), {name: '', status: '지상 이동', owned: false});
  assert.deepEqual(plateParts('내 조종 UAM0001\n순항'), {name: '내 조종 UAM0001', status: '순항', owned: true});
  // Every status the map can write is known here, or it would be drawn as a name.
  for (const phase of ['parked', 'gate_out', 'takeoff', 'climb', 'cruise', 'descent', 'hold_exit', 'hold', 'hold_return', 'landing', 'gate_in', 'charge']) {
    const status = mapEntityLabel({kind: 'uam', entity_id: 'A', flight_phase: phase}, {labels: false});
    assert.ok(UAM_STATUS_WORDS.has(status), `${phase} -> ${status}`);
    assert.equal(plateParts(status).status, status);
  }
  const enRoute=mapEntityLabel({kind:'uam',source:'scenario',entity_id:'A',flight_phase:'cruise'},{labels:false});
  assert.equal(enRoute,'순항');
  assert.equal(plateParts(enRoute).status,enRoute);
  assert.equal(statusTone(enRoute),'flying');
  assert.deepEqual(['순항', '지상 이동', '공중 대기', '충전 중', '충전 완료', '주기장 대기'].map(statusTone),
    ['flying', 'ground', 'waiting', 'charging', 'ready', 'idle']);
});

test('one line tall whatever it says, and as wide as its two halves', () => {
  const collection = plates();
  const both = collection.measure('UAM0069\n순항'), name = collection.measure('UAM0069'), status = collection.measure('순항');
  assert.deepEqual([both.height, name.height, status.height], [PLATE_HEIGHT, PLATE_HEIGHT, PLATE_HEIGHT]);
  assert.ok(both.width > name.width && both.width > status.width && both.width < name.width + status.width);
  assert.ok(collection.measure('UAM0069\n지상 이동').width > both.width);
  assert.deepEqual(collection.measure(''), {width: 0, height: 0});
});

test('it stands where a label stood: text, place, fade and visibility reach both halves', () => {
  const collection = plates(), position = {x: 1, y: 2, z: 3};
  const plate = collection.add({id: 'scenario:UAM0069', position, text: 'UAM0069\n주기장 대기'});
  const [name, status] = collection.billboards.values;
  assert.equal(collection.length, 1); assert.equal(collection.billboards.values.length, 2);
  assert.equal(name.position, position); assert.equal(status.position, position);
  plate.pixelOffset = new C.Cartesian2(10, -24);
  // The text origin sits 8 x 4 inside the plate, as it did inside a label's background.
  assert.deepEqual([name.pixelOffset.x, name.pixelOffset.y], [2, -20]);
  assert.equal(status.pixelOffset.x, 2 + name.width - 1, 'the halves overlap by a pixel, so no gap opens between them');
  assert.equal(name.width + status.width, plate.size.width);
  plate.fillColor = white(.25);
  assert.deepEqual([name.color.alpha, status.color.alpha], [.25, .25]);
  plate.show = false; assert.deepEqual([name.show, status.show], [false, false]);
  plate.show = true; assert.deepEqual([name.show, status.show], [true, true]);
  const nudge = {x: .01, y: 0, z: 0}; plate.eyeOffset = nudge;
  assert.deepEqual([name.eyeOffset, status.eyeOffset], [nudge, nudge]);
  const moved = {x: 4, y: 5, z: 6}; plate.position = moved;
  assert.equal(name.position, moved); assert.equal(status.position, moved);

  // A new status is a new picture on the same billboard; the name half is untouched.
  const nameImage = name.imageKey, statusImage = status.imageKey;
  plate.text = 'UAM0069\n지상 이동';
  assert.equal(collection.billboards.values.length, 2);
  assert.equal(name.imageKey, nameImage); assert.notEqual(status.imageKey, statusImage);
  // Name only: the status half goes, and the name closes its own right end.
  plate.text = 'UAM0069';
  assert.deepEqual(collection.billboards.values, [name]); assert.notEqual(name.imageKey, nameImage);
  plate.text = '주기장 대기';
  assert.equal(collection.billboards.values.length, 1); assert.equal(plate.text, '주기장 대기');

  assert.equal(collection.remove(plate), true);
  assert.equal(collection.billboards.values.length, 0); assert.equal(collection.length, 0);
});

test('a fleet shares its pictures: one per name and one per status, not one per pair', () => {
  const collection = plates();
  for (let index = 0; index < 40; index++) collection.add({id: String(index), text: `UAM${String(index).padStart(4, '0')}\n${index % 2 ? '주기장 대기' : '순항'}`});
  assert.equal(collection.images.size, 42);
  for (const plate of collection.values) plate.text = plate.text.replace('주기장 대기', '충전 중');
  assert.equal(collection.images.size, 43);
  collection.show = false; assert.equal(collection.billboards.show, false); assert.equal(collection.show, false);
});

test('the canvas measures translated status captions without changing flight phases or tail numbers',()=>{
  const collection=plates(),plate=collection.add({text:'UAM0039\n주기장 대기',position:{x:0,y:0,z:0}});
  const before=plate.size.width,version=collection.generation;
  collection.setStatusWords(word=>word==='주기장 대기'?'Parked at stand':word);
  assert.equal(plate.text,'UAM0039\n주기장 대기');
  assert.ok(plate.size.width>before);
  assert.equal(collection.measure(plate.text).width,plate.size.width);
  assert.equal(collection.layout('주기장 대기').status,'주기장 대기');
  collection.setStatusWords(word=>word==='주기장 대기'?'Parked at stand':word);
  assert.equal(collection.generation,version+1);
  collection.setStatusWords(word=>word);
  assert.equal(plate.size.width,before);
  // One's own flight, and a status with numbers in it: asked for once, whatever is drawn how often.
  const own=collection.add({text:'내 조종 KP2A\n탑승 1/2명'}),asked=[];
  collection.setStatusWords(text=>{asked.push(text);return text.replace(/^내 조종 (.+)/,'My control: $1').replace(/^탑승 (.+)명$/,'$1 on board');});
  for(let turn=0;turn<3;turn++){own.text='내 조종 KP2A';own.text='내 조종 KP2A\n탑승 1/2명';}
  assert.deepEqual([collection.layout(own.text).name,collection.word('탑승 1/2명')],['My control: KP2A','1/2 on board']);
  assert.equal(asked.length,new Set(asked).size);
  assert.ok(!asked.includes('UAM0039'),'a tail number is no word');
  collection.destroy();
});
