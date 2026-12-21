// What a page that goes with the flight must credit, handed to the workspace sidebar's 출처 while the page is shown
// inside the reality view's frame, as the flight scene hands its own (DESIGN.md "출처": credits do not sit on or
// under the content). Opened on its own, outside the frame, a page keeps its own credit line instead; the rule
// `body[data-embedded] … { display:none; }` in reality_view.css hides that line inside the frame.
import {hideCredits, showCredits} from '../../../../../platform/web/shell/scene_credits.js';

// The frame's document when this page is shown in the reality view's frame, else null.
export function frameDocument(win = window) {
  try {
    return win.parent !== win && win.frameElement ? win.parent.document : null;
  } catch {
    return null;
  }
}

// Hands `lines` ({label, url}) to the sidebar under `owner`, again whenever called, and takes them back when the
// page goes. Returns whether the page is in the frame.
export function creditInFrame(owner, lines, win = window) {
  const top = frameDocument(win);
  if (!top) return false;
  showCredits(top, owner, {lines});
  if (!win.__companionCredits?.has(owner)) {
    (win.__companionCredits ??= new Set()).add(owner);
    win.addEventListener('pagehide', () => hideCredits(top, owner), {once: true});
  }
  return true;
}

export const CAMPUS_CREDITS = Object.freeze([
  {label: '건국대 항공사진과 건물 © 국토교통부 브이월드', url: 'https://www.vworld.kr/'},
  {label: '도서관 사진: Gyuwon Lee, Konkukeditor (CC BY-SA 4.0)', url: '/visual-assets/environment/urban_photography/attribution.md'},
  {label: '노면 사진: Crane21c (CC BY 2.0 KR)', url: '/visual-assets/environment/urban_photography/attribution.md'},
  {label: 'Poly Haven', url: 'https://polyhaven.com/license'},
  {label: 'Car Concept: Eric Chadwick', url: 'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept'},
  {label: '시내버스 모델: tevy', url: 'https://tevy.dev/models/city-bus'},
  {label: '사람 모델: Rocketbox, Avatar Studio', url: '/visual-assets/environment/urban_photography/rocketbox_license.txt'},
]);

export const MAP_CREDITS = Object.freeze([
  {label: '© OpenStreetMap', url: 'https://www.openstreetmap.org/copyright'},
  {label: 'VWorld', url: 'https://www.vworld.kr/'},
  {label: '모델 출처', url: '/visual-assets/environment/urban_photography/attribution.md'},
]);
