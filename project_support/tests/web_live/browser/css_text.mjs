// Stylesheets as the dark theme renders them. The pre-2026-11 panel sheets wrap
// each colour literal as var(--lt-…, literal) so the light theme can replace it
// (design_system/light_legacy.css); in the dark theme the literal is what is
// painted, so tests that read a panel's colours read them unwrapped.
import {readFileSync} from 'node:fs';

const WRAPPED=/var\(--lt-[a-z0-9-]+,\s*([^()]*?(?:\([^()]*\))?)\)/g;
export function darkCss(text){
  let previous;
  do{previous=text;text=text.replace(WRAPPED,'$1');}while(text!==previous);
  return text;
}
export function readDarkCss(url){return darkCss(readFileSync(url,'utf8'));}
