// A direct link to the geographic study only needs local rasters and the frame.
import {lonePage} from '../../../../../platform/web/shell/lone_page.js';
import {startWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
import {CommStudio} from './comm_studio.js';

await startWorkspace(window);
const response = await fetch('/api/v1/solutions');
if (!response.ok) throw new Error('솔루션 목록 읽기 실패');
const {solutions} = await response.json();
const solution = solutions.find(s => s.domain === 'uam' && s.id === 'design_analysis');
const mode = solution?.stages.flatMap(s => s.items).find(i => i.opens === 'infrastructure' && i.state === 'ready');
if (!mode) throw new Error('통신 범위 모듈 없음');
const shell = lonePage({document, window, solutions, pages: {infrastructure: host => new CommStudio({document, window, host}).start()}});
const loading = document.getElementById('loading');
loading.hidden = true;
loading.dataset.phase = 'ready';
await shell.open(solution, mode);
