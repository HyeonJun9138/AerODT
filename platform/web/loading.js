// Adapted from ICDCDT's work-reported loading phases; never invent completion.
export class LoadingPhases {
  constructor(keys,weights={}) { this.keys = keys; this.weights=weights; this.done = new Set(); this.error = null; }
  complete(key) { if (this.keys.includes(key)) this.done.add(key); }
  fail(key, message) { this.done.delete(key); this.error = message; }
  get percent() { return Math.round(this.keys.reduce((sum,key)=>sum+(this.done.has(key)?this.weights[key]??1:0),0)/this.keys.reduce((sum,key)=>sum+(this.weights[key]??1),0)*100); }
  get ready() { return !this.error && this.done.size === this.keys.length; }
}
export function smoothProgress(shown,target,dtMs) {
  return shown+(target-shown)*(1-Math.exp(-Math.max(0,dtMs)/220));
}
// A line of the loading screens says what is on its way in a word or two; the moving line above it says that it goes on.
export const loadingWord=text=>String(text??'').replace(/(?:…|\.{3})$/,'');

// Non-blocking status under the clock. The bar borrows no space from the
// controls. No value means that we are still waiting for a measurable step.
export function updateLoadingLine(line,label,share=null) {
  if(line.hidden!==!label)line.hidden=!label;
  const value=label&&Number.isFinite(share)?String(Math.round(Math.max(0,Math.min(1,share))*1000)/10):null;
  if(label&&line.getAttribute('aria-label')!==label)line.setAttribute('aria-label',label);
  if(line.getAttribute('aria-valuenow')===value)return;
  if(value===null){
    line.removeAttribute('aria-valuenow');
    line.style.removeProperty('--loading-progress');
  }else{
    line.setAttribute('aria-valuenow',value);
    line.style.setProperty('--loading-progress',value+'%');
  }
}

// The word under a line changes softly: the new one comes up in the place of the old.
export function turnWord(node, text) {
  if (!node || node.textContent === text) return;
  const first = !node.textContent;
  node.textContent = text;
  if (!first && !node.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
    node.animate?.([{opacity: .15, transform: 'translateY(5px)'}, {opacity: 1, transform: 'none'}], {duration: 260, easing: 'ease-out'});
}
