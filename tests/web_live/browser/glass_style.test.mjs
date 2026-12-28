import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';

const css=readFileSync(new URL('../../../platform/web/styles.css',import.meta.url),'utf8');
const rule=selector=>css.match(new RegExp(`(?:^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\{([^}]+)\\}`))?.[1] ?? '';

test('shared HUD and selected drawer use the neutral glass surface',()=>{
  assert.match(css,/--panel-glass:/);
  assert.match(rule('.glass'),/background:var\(--panel-glass\)/);
  assert.match(rule('#selection'),/background:var\(--panel-glass\)/);
  assert.match(css,/--panel-glass:var\(--adt-color-surface-overlay\),var\(--adt-color-surface-under\);/,
    'the glass gradient over the mean colour of the map: nothing of the moving map shows through the text');
  assert.match(css,/button:focus-visible/);
});

// The mean colour of a city view by day (Gwanghwamun) and by night (Jamsil) stands for the blurred map that used to show
// through: a panel may not turn lighter or darker by what lies under it instead.
test('a surface over the map keeps its tone by day and by night, in both themes',()=>{
  const tokens=readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8');
  const lightAt=tokens.indexOf(':root[data-theme="light"]{');
  for(const [theme,text] of [['dark',tokens.slice(0,lightAt)],['light',tokens.slice(lightAt)]]){
    const value=name=>text.match(new RegExp(name+':([^;]+);'))[1];
    const under=value('--adt-color-surface-under').match(/[\da-f]{2}/g).map(pair=>parseInt(pair,16));
    const alphas=[...(value('--adt-color-surface-overlay')+value('--adt-color-surface-float')).matchAll(/rgba\([^)]*,([\d.]+)\)/g)].map(([,alpha])=>Number(alpha));
    assert.equal(alphas.length,3,'both ends of the glass and the floating window');
    for(const [time,map] of [['day',[96,109,102]],['night',[39,49,63]]]){
      const shift=Math.max(...map.map((channel,i)=>Math.abs(channel-under[i])))*(1-Math.min(...alphas));
      assert.ok(shift<5,`${theme} by ${time}: ${shift.toFixed(1)} of 255`);
    }
  }
});

test('inside a window the glass lies on the window, not on the colour of the map',()=>{
  assert.match(css,/\.ww-shell,\.mw-main\{--adt-color-surface-under:transparent;--panel-glass:var\(--adt-color-surface-overlay\)\}/);
  const main=readFileSync(new URL('../../../platform/web/main_workspace.js',import.meta.url),'utf8');
  const windows=readFileSync(new URL('../../../platform/web/window_workspace.js',import.meta.url),'utf8');
  assert.match(main,/class:'mw-main'/);assert.match(windows,/ww-shell/);
});

test('rail, chips and settings share the gray glass while the map overlay stays bare',()=>{
  // The credits read over bright imagery on a surface of their own no more
  // than the rail does: every overlay wears the same grey glass.
  for(const selector of ['#rail','#layers','#settings-panel','#attribution']){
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
  assert.ok(blurred.length>3,'the reader finds the blurs that are left');
  assert.deepEqual(blurred.filter(([selector])=>!overAPage.has(selector)),[]);
});
