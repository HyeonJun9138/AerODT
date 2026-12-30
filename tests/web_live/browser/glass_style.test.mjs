import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';

const css=readFileSync(new URL('../../../platform/web/styles.css',import.meta.url),'utf8');
const rule=selector=>css.match(new RegExp(`(?:^|[}/])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\{([^}]+)\\}`))?.[1] ?? '';

test('shared HUD and selected drawer use the neutral glass surface',()=>{
  assert.match(css,/--panel-glass:/);
  assert.match(rule('.glass'),/background:var\(--panel-glass\)/);
  assert.match(rule('#selection'),/background:var\(--panel-glass\)/);
  assert.match(css,/--panel-glass:var\(--adt-color-surface-float\);/,'the one surface of everything that lies over the map');
  assert.match(css,/button:focus-visible/);
});

// A panel may not turn lighter or darker by what lies under it, nor let a moving map through its words.
test('a surface over the map is opaque in both themes, so the map under it never reaches its words',()=>{
  const tokens=readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8');
  const lightAt=tokens.indexOf(':root[data-theme="light"]{');
  for(const text of [tokens.slice(0,lightAt),tokens.slice(lightAt)])
    assert.match(text.match(/--adt-color-surface-float:([^;]+);/)[1],/^#[\da-f]{6}$/);
});

test('rail, chips and settings share the gray glass while the map overlay stays bare',()=>{
  // The credits read over bright imagery on a surface of their own no more
  // than the rail does: every overlay wears the same grey glass.
  for(const selector of ['#rail','#layers','#attribution']){
    assert.doesNotMatch(rule(selector),/background:(?:#|rgb|linear-gradient)/,`${selector} keeps the shared .glass surface`);
    assert.doesNotMatch(rule(selector),/backdrop-filter/,`${selector} does not blur the map`);
  }
  assert.match(rule('.brand-mark'),/(?:^|;)background:transparent(?:;|$)/);
  assert.equal(rule('header'),'');
  assert.equal(rule('#program-footer'),'');
});

// A blurred surface over the live map is filtered again with every frame of the map under it, on every computer: the
// work window did it under a background nothing shows through. What still blurs stands over a page, not over the map.
test('no surface over the live map blurs it',()=>{
  const web=new URL('../../../platform/web/',import.meta.url);
  const sheets=[...readdirSync(web,{recursive:true}).map(String).filter(name=>name.endsWith('.css')).map(name=>new URL(name.replaceAll('\\','/'),web)),
    new URL('../../../solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.css',import.meta.url)];
  const overAPage=new Set(['.adt-card','.domain-confirm','.sch-dialog::backdrop','.cal-dialog','.cal-dialog::backdrop',
    '.research-access::backdrop','.studio-shell__page','.access']);
  const blurred=[];
  for(const sheet of sheets){
    const text=readFileSync(sheet,'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
    for(const [,selector,body] of text.matchAll(/([^{};]+)\{([^{}]*)\}/g))
      if(/backdrop-filter:\s*(?!none)/.test(body))blurred.push([selector.trim(),decodeURIComponent(sheet.pathname).split('/').at(-1)]);
  }
  assert.deepEqual(blurred.filter(([selector])=>!overAPage.has(selector)),[]);
});
