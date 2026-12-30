import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ensureShellStyles,SHELL_STYLES} from '../../../platform/web/stylesheet_coherence.js';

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

test('a server fingerprint is already current even when the fallback version is different',async()=>{
  const links=SHELL_STYLES.map(url=>({getAttribute:()=>url.split('?')[0]+'?h=ab12cd34ef56',
    set href(next){assert.fail('refetch of verified file '+next);}}));
  await ensureShellStyles({baseURI:'http://localhost:8766/',querySelectorAll:()=>links});
});

test('the picker does not request the operations panel tree and the map still receives it before shell rules',()=>{
  const read=name=>readFileSync(new URL('../../../platform/web/'+name,import.meta.url),'utf8');
  const html=read('index.html');
  assert.doesNotMatch(read('styles.css'),/@import/);
  const group=html.match(/<template id="map-panel-styles">([\s\S]*?)<\/template>/)[1];
  assert.match(group,/psu_panel\.css/);
  assert.match(group,/display_settings\.css/);
  assert.match(group,/simulation\.css/);
  assert.ok(html.indexOf(group)<html.indexOf('href="/static/styles.css'));
  const boot=html.match(/<script>([^<]*?workspace-styles[\s\S]*?)<\/script>/)[1];
  for(const startStudio of ['home',undefined]){
    const used=[];
    const document={documentElement:{dataset:{startStudio}},head:{append:e=>used.push(e)},getElementById:id=>({content:id,after:e=>used.push(e)})};
    new Function('document',boot)(document);
    assert.deepEqual(used,startStudio?[]:['map-panel-styles','workspace-styles']);
  }
});

test('a study holds the flight styles at their intended position until a live map opens',()=>{
  const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
  const styles=html.match(/<template id="workspace-styles">([\s\S]*?)<\/template>/)[1];
  const boot=html.match(/<script>([^<]*?workspace-styles[\s\S]*?)<\/script>/)[1];
  for(const startStudio of ['studies','mission']){
    const links=Array.from(styles.matchAll(/<link [^>]*href="([^"]+)"([^>]*)>/g),([,href,attrs])=>({
      href,dataset:{studio:attrs.match(/data-studio="([^"]+)"/)?.[1]},removeAttribute(key){if(key==='rel')this.asleep=true;},
    }));
    const content={querySelectorAll:selector=>selector.includes(':not')?links.filter(l=>l.dataset.studio!=='all'):links};
    const panels=html.match(/<template id="map-panel-styles">([\s\S]*?)<\/template>/)[1];
    const used=[],panelTemplate={content:{querySelector(selector){
      assert.equal(selector,'link[data-studio="mission"]');
      return panels.match(/<link [^>]*href="([^"]+)"[^>]*data-studio="mission"/)?.[1];
    }},after:link=>used.push(link)};
    const document={documentElement:{dataset:{startStudio}},head:{append:e=>used.push(e)},
      getElementById:id=>id==='map-panel-styles'?panelTemplate:{content}};
    new Function('document',boot)(document);
    assert.deepEqual(used,startStudio==='mission'?['/static/display_settings.css',content]:[content]);
    const active=links.filter(l=>!l.asleep).map(l=>l.href).join(' ');
    for(const sheet of ['vertiport_studio.css','design_page.css','route_studio.css','traffic_editor.css','psu_lab.css','map_cards.css'])
      assert.equal(active.includes(sheet),startStudio==='studies',sheet);
    assert.match(active,/app_sidebar\.css/);
    assert.doesNotMatch(active,/joystick|cockpit_entry/);
    assert.ok(links.every(link=>!link.asleep||'flightStyle' in link.dataset));
  }
});

test('standalone studios keep the sidebar and frame without the unused map panels',()=>{
  const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
  const boot=html.match(/<script>([^<]*?workspace-styles[\s\S]*?)<\/script>/)[1];
  const styles=html.match(/<template id="workspace-styles">([\s\S]*?)<\/template>/)[1];
  for(const startStudio of ['cinema','flight_lab','comm']){
    const links=Array.from(styles.matchAll(/<link [^>]*href="([^"]+)"([^>]*)>/g),([,href,attrs])=>({
      href,dataset:{studio:attrs.match(/data-studio="([^"]+)"/)?.[1]},remove(){this.removed=true;},
    }));
    const used=[];
    const content={querySelectorAll:()=>links};
    const document={documentElement:{dataset:{startStudio}},head:{append:e=>used.push(e)},getElementById:id=>{
      assert.equal(id,'workspace-styles');return {content};
    }};
    new Function('document',boot)(document);
    assert.deepEqual(used,[content]);
    const active=links.filter(link=>!link.removed).map(link=>link.href).join(' ');
    assert.match(active,/app_sidebar\.css/);assert.match(active,/frame\.css/);
    assert.doesNotMatch(active,/twinning|psu_lab|vertiport|route_studio|joystick_setup/);
    assert.equal(active.includes('comm_studio.css'),startStudio==='comm');
  }
});

test('a fresh shell already links the exact versions so boot never refetches its style tree',async()=>{
  const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
  const links=[...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(([,href])=>({getAttribute:()=>href,
    set href(next){assert.fail('already loaded '+href+' replaced by '+next);}}));
  await ensureShellStyles({baseURI:'http://localhost:8766/',querySelectorAll:()=>links,createElement:()=>assert.fail('missing style')});
});
