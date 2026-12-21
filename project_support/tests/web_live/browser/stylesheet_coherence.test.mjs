import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ensureShellStyles,SHELL_STYLES} from '../../../../user_application/web/stylesheet_coherence.js';

test('an old page receives the current shell styles before the app starts',async()=>{
  const links=[];
  const link=href=>({
    getAttribute(name){return name==='href'?this.current:null;},
    set href(value){this.current=value;queueMicrotask(()=>this.onload?.());},
    get href(){return this.current;},
    current:href,
  });
  links.push(link('/static/styles.css?v=old'),link('/static/window_workspace.css?v=old'));
  const document={baseURI:'http://localhost:8766/',head:{append(node){links.push(node);}},
    querySelectorAll:()=>links,createElement:()=>link(null)};
  await ensureShellStyles(document);
  assert.deepEqual(links.map(item=>item.getAttribute('href')),SHELL_STYLES);
});

test('a fresh shell already links the exact versions so boot never refetches its style tree',async()=>{
  const html=readFileSync(new URL('../../../../user_application/web/index.html',import.meta.url),'utf8');
  const links=[...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(([,href])=>({getAttribute:()=>href,
    set href(next){assert.fail('already loaded '+href+' replaced by '+next);}}));
  await ensureShellStyles({baseURI:'http://localhost:8766/',querySelectorAll:()=>links,createElement:()=>assert.fail('missing style')});
});
