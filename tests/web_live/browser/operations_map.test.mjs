// The map in the head of 운용 (shell/operations_map.js): drawn from the example network, fetched with that list only.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {PORTS} from '../../../platform/web/shell/operations_ports.js';
import {showOperationsMap} from '../../../platform/web/shell/operations_map.js';

const root=new URL('../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const network=name=>JSON.parse(read('data/simulation/examples/seoul_uam/'+name+'.json'));

test('the drawing shows the example network of today: run tools/visual_assets/render_operations_map.py after a change',()=>{
  const tool=read('tools/visual_assets/render_operations_map.py');
  const [west,east,south,north]=tool.match(/^WEST, EAST, SOUTH, NORTH = (.+)$/m)[1].split(',').map(Number);
  const inside=network('vertiports').vertiports.filter(port=>port.longitude>west&&port.longitude<east&&port.latitude>south&&port.latitude<north);
  assert.ok(inside.length>=18);
  assert.deepEqual(PORTS.map(port=>port.ko),inside.map(port=>port.name));
  for(const [index,port] of inside.entries()){
    const mark=PORTS[index];
    assert.ok(Math.abs(mark.x-(port.longitude-west)/(east-west)*100)<.02,mark.ko);
    assert.ok(Math.abs(mark.y-(north-port.latitude)/(north-south)*100)<.02,mark.ko);
    assert.ok(mark.en&&!/[가-힣]/.test(mark.en),mark.ko);assert.match(mark.side,/^[ewns]$/);
  }
  // Every vertiport is joined to the routes: a leg of the drawing begins or ends where it stands.
  const svg=read('platform/web/shell/branding/domains/operations_routes.svg');
  const [,width,height]=svg.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number);
  const ends=[...svg.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(([,x,y])=>[Number(x),Number(y)]);
  for(const mark of PORTS)assert.ok(ends.some(([x,y])=>Math.hypot(x-mark.x/100*width,y-mark.y/100*height)<.5),mark.ko+' stands beside the routes');
  // The land has the same shape as the routes laid over it.
  const css=read('platform/web/shell/operations_map.css');
  assert.ok(css.includes(`aspect-ratio:${width}/${height}`));
  for(const [,file] of css.matchAll(/url\((branding[^)]+)\)/g))assert.ok(existsSync(browserResourceFile('/static/shell/'+file)),file);
});

test('one map behind the title, its names in the language of the moment',()=>{
  const heading=new FakeElement('div'),title=new FakeElement('h2'),head=new FakeElement('head');
  heading.append(title);heading.prepend=node=>title.before(node);
  const page={createElement:tag=>new FakeElement(tag),head};
  showOperationsMap(page,heading,'ko');
  const names=()=>[...heading.querySelectorAll('.operations-map__name')].map(node=>node.textContent);
  assert.deepEqual(names(),PORTS.map(port=>port.ko));
  assert.notEqual(heading.children[0],title,'it stands before the title, so the words are drawn over it');
  assert.equal(heading.children[0].getAttribute('hidden'),'','no names stand bare before the style sheet');
  head.children[0].onload();
  assert.equal(heading.children[0].getAttribute('hidden'),null);
  showOperationsMap(page,heading,'en');
  assert.deepEqual(names(),PORTS.map(port=>port.en));
  assert.equal(heading.children.length,2);
  assert.deepEqual(head.children.map(node=>node.attributes.href),['/static/shell/operations_map.css']);
});

test('only the list of 운용 asks for the map, and the start of the page does not carry it',()=>{
  const list=read('platform/web/shell/task_directory.js');
  assert.match(list,/if\(domain==='uam'&&!this\.research\)this\.drawMap\(\);/);
  for(const file of ['platform/web/app.js','platform/web/index.html','platform/web/shell/home_screen.js','platform/web/shell/domain_carousel.js','platform/web/shell/task_directory.js'])
    assert.doesNotMatch(read(file),/^\s*import [^(]*operations_(?:map|ports)|href="[^"]*operations_map/m,file);
});
