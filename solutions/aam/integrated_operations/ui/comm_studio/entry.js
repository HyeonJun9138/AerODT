// A direct link to the geographic study only needs local rasters and the studio shell.
import {StudioShell} from '../../../../../platform/web/shell/studio_shell.js';
import {CREDITS_EVENT,CreditBook} from '../../../../../platform/web/shell/scene_credits.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {CommStudio} from './comm_studio.js';
import {startWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';

await startWorkspace(window);

// Opened from a direct link there is no workspace sidebar to keep the map's credits (shell/scene_credits.js): the
// frame's bar keeps a quiet 출처 at its end instead, and the list opens under it. Returns what takes it away again.
function creditsInBar(document,root) {
  const bar=root?.querySelector('.studio-shell__bar');
  if(!bar)return ()=>{};
  const make=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text)node.textContent=text;return node;};
  const book=new CreditBook();
  const button=make('button','adt-btn adt-btn--quiet adt-btn--s cs-credits-button');
  button.type='button';button.hidden=true;button.title='출처';
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','cs-credits');
  button.append(iconNode(document,'info',{size:16,className:'adt-icon'}),make('span',null,'출처'));
  const panel=make('section','cs-credits');panel.id='cs-credits';panel.hidden=true;panel.setAttribute('aria-label','출처');
  const fill=()=>{
    const groups=book.entries().map(entry=>{
      const group=make('div','cs-credits__group');
      group.append(...entry.nodes);
      for(const line of entry.lines){
        const row=make('p');
        if(line.url){const link=make('a',null,line.label);link.href=line.url;link.target='_blank';link.rel='noopener noreferrer';row.append(link);}
        else row.textContent=line.label;
        group.append(row);
      }
      return group;
    });
    panel.replaceChildren(...groups);
  };
  const open=show=>{
    show=Boolean(show)&&!book.empty;
    if(show)fill();
    panel.hidden=!show;button.setAttribute('aria-expanded',String(show));
  };
  button.onclick=()=>open(panel.hidden);
  const theme=bar.querySelector('[data-studio-theme]');
  if(theme)theme.before(button);else bar.append(button);
  bar.append(panel);
  const take=event=>{
    if(!book.take(event.detail))return;
    button.hidden=book.empty;
    if(book.empty)open(false);else if(!panel.hidden)fill();
  };
  const outside=event=>{if(!panel.hidden&&!panel.contains(event.target)&&!button.contains(event.target))open(false);};
  const key=event=>{if(event.key==='Escape'&&!panel.hidden){event.stopPropagation();open(false);button.focus();}};
  document.addEventListener(CREDITS_EVENT,take);document.addEventListener('pointerdown',outside,true);panel.addEventListener('keydown',key);
  return ()=>{
    document.removeEventListener(CREDITS_EVENT,take);document.removeEventListener('pointerdown',outside,true);
    button.remove();panel.remove();
  };
}

async function openCommStudio() {
  const response = await fetch('/api/v1/solutions');
  if (!response.ok) throw new Error('솔루션 목록 읽기 실패');
  const {solutions} = await response.json();
  const solution = solutions.find(s => s.domain === 'uam' && s.id === 'design_analysis');
  const mode = solution?.stages.flatMap(s => s.items).find(i => i.opens === 'infrastructure' && i.state === 'ready');
  if (!mode) throw new Error('CommSim 모듈 없음');
  const dropCredits = creditsInBar(document, document.getElementById('studio-shell'));
  window.addEventListener('pagehide', dropCredits, {once: true});
  const shell = new StudioShell({
    document, root: document.getElementById('studio-shell'),
    pages: {infrastructure: host => new CommStudio({document, window, host}).start()},
    onBack() {
      history.replaceState(null, '', '#/uam/design_analysis');
      location.reload();
    },
  });
  window.addEventListener('pagehide', () => shell.destroy(), {once: true});
  const loading = document.getElementById('loading');
  loading.hidden = true;
  loading.dataset.phase = 'ready';
  await shell.open(solution, mode);
}

await openCommStudio();
