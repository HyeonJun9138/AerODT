// Optional, offline at build time once Rollup has been installed in the workspace.
// No npm packages, source maps or build manifests are mounted as public directories.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, posix, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = join(root, 'data/workspace/build/web_modules');
const output = join(work, 'public');
const version = '4.59.0';
const tool = join(work, 'node_modules/rollup/dist/es/rollup.js');
if (!existsSync(tool)) throw new Error('Install rollup@'+version+' in data/workspace/build/web_modules (tools/README.md)');
const {rollup, VERSION} = await import(pathToFileURL(tool));
if (VERSION !== version) throw new Error('Expected rollup@'+version+', found '+VERSION);

const sha256 = body => createHash('sha256').update(body).digest('hex');
const manifest = {format:1, entries:{}, sources:{}, files:{}};
const mounts = {'/static/':'platform/web/', '/communication/':'communication/browser/', '/visualization/':'visualization/web/'};
const solutions = JSON.parse(readFileSync(join(root, 'platform/web/solution_asset_paths.json'), 'utf8'));
function sourceFile(id) {
  if (!id.endsWith('.js') || id.includes('\\') || id !== posix.normalize(id)) throw new Error('Unexpected URL '+id);
  for (const [prefix, folder] of Object.entries(mounts)) {
    if (id.startsWith(prefix)) return join(root, folder, id.slice(prefix.length));
  }
  if (solutions.some(route => route.file ? id===route.current : id.startsWith(route.current+'/'))) return join(root,id.slice(1));
  throw new Error('Not a public UI module: '+id);
}

// These have an independent <script> in the shell. Keep their single live
// instance and let the page resolve its exact URL via the normal import map.
const outside = new Set(['/static/design_system/viewport_units.js','/static/design_system/motion_setting.js',
  '/static/design_system/motion.js','/static/shell/tooltip.js','/static/shell/interior_language.js','/static/shell/home_language.js']);
const ui = {
  name:'dashboard',
  resolveId(specifier, from) {
    if (!/^[./]/.test(specifier)) return {id:specifier, external:true};
    const path = specifier.startsWith('/') ? specifier : posix.resolve(posix.dirname(from), specifier);
    const id = path.replace(/^\/platform\/web\//, '/static/');
    return outside.has(id) ? {id, external:'absolute'} : id;
  },
  load(id) {
    const body = readFileSync(sourceFile(id));
    manifest.sources[id] = sha256(body);
    // A few modules also run from file: in the node tests. Resolve the
    // browser branch here so its shared imports belong to the same graph.
    const code = body.toString('utf8').replace(/import\.meta\.url\.startsWith\('file:'\)\s*\?\s*'[^']*'\s*:\s*('[^']*')/g, '$1');
    return id.endsWith('/cockpit/seat_reports.js')
      ? code.replace(/import\(shared \+ '([\w_]+\.js)'\)/g, "import('/visualization/$1')") : code;
  },
  resolveImportMeta(property,{moduleId}) {
    // Workers, styles and model URLs are still relative to their source.
    if (property==='url') return '(globalThis.location.origin+'+JSON.stringify(moduleId)+')';
  },
};

const build = await rollup({
  input:{app:'/static/app.js', studio:'/static/shell/studio_entry.js', home:'/static/shell/home_entry.js'},
  treeshake:false, preserveEntrySignatures:'strict', plugins:[ui],
  onwarn(warning,warn) {if (warning.code!=='CIRCULAR_DEPENDENCY') warn(warning);},
});
function publish(name,body) {
  const path=join(output,name), temp=path+'.'+process.pid+'.tmp';
  if (existsSync(path) && sha256(readFileSync(path))===sha256(body)) return;
  writeFileSync(temp,body);
  renameSync(temp,path);
}
try {
  const generated = await build.generate({format:'es',entryFileNames:'[name]-[hash].js',
    chunkFileNames:'[name]-[hash].js',hoistTransitiveImports:false});
  mkdirSync(output,{recursive:true});
  for (const item of generated.output) {
    if (item.type!=='chunk' || !/^[\w][\w.-]*-[\w-]{8}\.js$/.test(item.fileName)) throw new Error('Unexpected output: '+item.fileName);
    publish(item.fileName,item.code);
    if (item.isEntry) manifest.entries[item.facadeModuleId]=item.fileName;
    manifest.files[item.fileName]=sha256(item.code);
  }
  // Readers can continue serving the previous build until the new one is complete.
  publish('manifest.json',JSON.stringify(manifest));
  console.log(Object.keys(manifest.sources).length+' modules, '+generated.output.length+' chunks',manifest.entries);
} finally {
  await build.close();
}
