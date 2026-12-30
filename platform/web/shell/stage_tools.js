// The tools of every page with a picture, always these, in this order, under these names (DESIGN.md "위 막대"):
// 시점, 표시, 촬영, then the page's panel. A page says what each one holds; the names, pictures and places are here.
// ⋯ ends on every page with the same three rows: 전체 화면, 도움말, 설정.
import {toggleStageOnly} from './stage_only.js';

export const STAGE_TOOLS = Object.freeze({
  view: {icon: 'eye', ko: '시점', en: 'View'},
  display: {icon: 'layers', ko: '표시', en: 'Show'},
  capture: {icon: 'camera', ko: '촬영', en: 'Capture'},
  panel: {icon: 'panel', ko: '패널', en: 'Panel'},
});
const made = (id, say, own) => ({id, icon: own.icon ?? STAGE_TOOLS[id].icon, label: own.label ?? say(STAGE_TOOLS[id].ko, STAGE_TOOLS[id].en), ...own});

// say(ko, en): the word in the page's language.
//   view:    {value: '추적', menu: () => rows}       the viewpoint now and its list; it carries its word on the bar
//   display: {menu: () => rows}                     what is drawn on the stage: rows with `checked` and `keep: true`
//   capture: {menu: () => rows} or {press}          사진, 녹화, 촬영함
//   panel:   {label, icon, pressed, press}          shows and hides the page's one panel, under the panel's own name
export function stageTools({say = ko => ko, view = null, display = null, capture = null, panel = null}) {
  return [view && made('view', say, {text: true, ...view}), display && made('display', say, display), capture && made('capture', say, capture),
    panel && made('panel', say, {text: true, ...panel})].filter(Boolean);
}
// The rows of ⋯: the page's own, a rule, the common three. help: opens the page's list of keys and hands.
export function moreRows({say = ko => ko, rows = [], help = null, document = globalThis.document} = {}) {
  // The keys are named where there is a keyboard.
  const touch = document?.defaultView?.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches;
  return [...rows, ...(rows.length ? ['rule'] : []),
    {icon: 'expand', label: say('전체 화면', 'Full screen'), hint: touch ? null : 'F', press: () => toggleStageOnly(document)},
    help && {icon: 'help', label: say('도움말', 'Help'), hint: touch ? null : '?', press: help},
    {id: 'settings', icon: 'sliders', label: say('설정', 'Settings'), press: async () => (await import('./settings_window.js')).openSettings()}].filter(Boolean);
}
