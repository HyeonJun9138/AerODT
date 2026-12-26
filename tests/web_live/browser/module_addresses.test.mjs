// A browser keeps one module for each address. The same file under two addresses, with and without a mark such as
// `?v=2`, or below `/static/` and below `/platform/web/`, is two modules with a state and a memory of their own. The
// server lets every module be asked for again on each load (`Cache-Control: no-cache`), so an address needs no mark to
// bring the newest file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, relative} from 'node:path';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const files = ['platform/web', 'visualization/web', 'communication/browser', 'solutions'].flatMap(folder =>
  readdirSync(join(root, folder), {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && /\.(m?js|html)$/.test(entry.name))
    .map(entry => relative(root, join(entry.parentPath ?? entry.path, entry.name)).replaceAll('\\', '/')));

test('no address of a browser module carries a mark', () => {
  assert.ok(files.length > 300, `${files.length} files read`);
  const marked = files.flatMap(file => [...read(file).matchAll(/['"`][^'"`\s]*\.m?js\?[^'"`]*['"`]/g)]
    .map(found => `${file}: ${found[0]}`));
  assert.deepEqual(marked, []);
});

// Where the server keeps what it gives out below each address (application.py, solution_assets.py).
const FOLDERS = {'/static/': 'platform/web/', '/platform/web/': 'platform/web/', '/visualization/': 'visualization/web/',
  '/communication/': 'communication/browser/', '/solutions/': 'solutions/'};
const moved = JSON.parse(read('platform/web/solution_asset_paths.json'));
function fileAt(address) {
  for (const {previous, current, previous_entries = []} of moved) {
    const entry = previous_entries.find(name => address === `/static/${name.split('/').at(-1)}`);
    if (entry) return `${current}/${entry}`.slice(1);
    if (address === previous || address.startsWith(`${previous}/`)) return (current + address.slice(previous.length)).slice(1);
  }
  const mount = Object.keys(FOLDERS).find(prefix => address.startsWith(prefix));
  return mount && FOLDERS[mount] + address.slice(mount.length);
}

// Every module that a page or a worker comes to load, as address -> file. A worker does not know the import map of the page
// and has modules of its own: it is a start of its own.
const LINK = /(new URL\(\s*|\bfrom\s*|\bimport\s*\(?\s*)(['"`])((?:\/|\.{1,2}\/)[^'"`$\s]+\.m?js)\2/g;
function reached(starts, map, workers) {
  const found = new Map(), waiting = [...starts];
  while (waiting.length) {
    const address = waiting.pop();
    if (found.has(address)) continue;
    const file = fileAt(address);
    assert.ok(file && existsSync(join(root, file)), `${address} is no file of the program`);
    found.set(address, file);
    for (const [, kind, , link] of read(file).matchAll(LINK)) {
      const path = new URL(link, `http://page${address}`).pathname;
      if (kind.startsWith('new')) workers.add(path);
      else waiting.push(map && path.startsWith('/platform/web/') ? path.replace('/platform/web/', '/static/') : path);
    }
  }
  return found;
}

test('no page and no worker reaches a module under two addresses', () => {
  const workers = new Set(), graphs = new Map();
  for (const page of files.filter(file => file.endsWith('.html'))) {
    const text = read(page), address = `/${page.replace(/^platform\/web\//, 'static/')}`;
    const starts = [...text.matchAll(/['"]([^'"\s]+\.m?js)['"]/g)].map(found => new URL(found[1], `http://page${address}`))
      .filter(url => url.host === 'page' && fileAt(url.pathname)).map(url => url.pathname);
    graphs.set(page, reached(starts, text.includes('"/platform/web/":"/static/"'), workers));
  }
  for (const worker of workers) graphs.set(worker, reached([worker], false, workers));
  assert.ok(graphs.get('platform/web/index.html').size > 400, `${graphs.get('platform/web/index.html').size} modules in the main page`);
  const twice = [];
  for (const [start, graph] of graphs) {
    const addresses = Map.groupBy(graph.keys(), address => graph.get(address));
    for (const [file, all] of addresses) if (all.length > 1) twice.push(`${start}: ${file} as ${all.join(' and ')}`);
  }
  assert.deepEqual(twice, []);
});
