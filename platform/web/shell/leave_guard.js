// Before a page is left, by whatever way (the sidebar, ‹, the browser's back, the search, another solution), the page in
// sight may have a question: frame.guard(fn), where fn gives {title, detail, action, cancel, stay} or null. Refused, the
// page stays, stay() is called and nothing has moved. One way out asks once, whatever it goes through.
import {ask} from '../design_system/parts.js';

const guards = new Map();
let passing = false, asking = null, agreed = false;
// Whether the way out that is being taken was just agreed to: nothing asks a second time.
export const leaveAgreed = () => passing && agreed;
// inSight(): whether that page is the one that would be left. fn null takes the question away.
export function guardPage(owner, fn, inSight = () => true) { if (fn) guards.set(owner, {fn, inSight}); else guards.delete(owner); }
async function mayLeave(document) {
  agreed = false;
  for (const {fn, inSight} of [...guards.values()]) {
    const question = inSight() ? fn() : null;
    if (!question) continue;
    if (!await ask(document, {danger: true, ...question})) { question.stay?.(); return false; }
    agreed = true;
  }
  return true;
}
// Runs `run` once the page may be left; false when it stays. A second way out while the question stands is not taken.
export async function leavePage(run, {document = globalThis.document, refused = () => {}} = {}) {
  if (passing || !guards.size) return run();
  if (asking) { refused(); return false; }
  asking = mayLeave(document);
  const free = await asking.finally(() => { asking = null; });
  if (!free) { refused(); return false; }
  passing = true;
  const timer = setTimeout(() => { passing = false; }, 3000);
  try { return await run(); } finally { clearTimeout(timer); passing = false; }
}
