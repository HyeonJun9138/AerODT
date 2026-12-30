// A direct link to the geographic study only needs local rasters and the frame.
import {lonePage, pageLoading} from '../../../../../platform/web/shell/lone_page.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {DOMAIN_LOADING_WORDS} from '../../../../../platform/web/shell/domain_loading.js';
import {startWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
import {CommStudio} from './comm_studio.js';

const loading = pageLoading(document);
const words = DOMAIN_LOADING_WORDS[readHomeLanguage() === 'en' ? 'en' : 'ko'];
loading.advance(18, words.pages);
await startWorkspace(window);
loading.advance(32, words.pages);
const response = await fetch('/api/v1/solutions');
if (!response.ok) throw new Error('솔루션 목록 읽기 실패');
const {solutions} = await response.json();
const solution = solutions.find(s => s.domain === 'uam' && s.id === 'design_analysis');
const mode = solution?.stages.flatMap(s => s.items).find(i => i.opens === 'infrastructure' && i.state === 'ready');
if (!mode) throw new Error('통신 범위 모듈 없음');
const shell = lonePage({document, window, solutions, pages: {infrastructure: host => new CommStudio({document, window, host}).start()}});
shell.root.inert = true;
loading.advance(45, words.map);
const studio = await shell.open(solution, mode, {covered: true, onProgress: share => {
  loading.advance(45 + 50 * share, share < .6 ? words.map : words.view);
}});
if (studio && !studio.failed) loading.advance(100, words.ready);
loading.close(shell);
