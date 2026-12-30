// Screen theme: a browser-local presentation preference. It never reaches the
// server and never changes what the twin shows, only how it is painted.
export const THEME_KEY='aerodt.theme.v1';
export const THEMES=Object.freeze(['dark','light']);

// The same rule runs inline in index.html before first paint, so the entry
// screen never flashes the other theme. Keep the two in step.
export function resolveTheme({stored,prefersLight=false}={}){
  if(THEMES.includes(stored))return stored;
  return prefersLight?'light':'dark';
}
export function readStoredTheme(storage=globalThis.localStorage){
  try{return storage?.getItem(THEME_KEY)??null;}catch{return null;}
}
export function currentTheme(document=globalThis.document){
  return document?.documentElement?.dataset?.theme==='light'?'light':'dark';
}
export function applyTheme(theme,{document=globalThis.document,storage=globalThis.localStorage,remember=true}={}){
  const value=THEMES.includes(theme)?theme:'dark';
  document.documentElement.dataset.theme=value;
  if(remember)try{storage?.setItem(THEME_KEY,value);}catch{}
  document.dispatchEvent?.(new CustomEvent('aerodt-theme',{detail:{theme:value}}));
  return value;
}
export function toggleTheme(options={}){
  return applyTheme(currentTheme(options.document)==='light'?'dark':'light',options);
}
// What was chosen: 'light', 'dark', or 'system' where nothing is kept and the device says (settings, 밝기).
export function themeChoice(storage=globalThis.localStorage){
  const stored=readStoredTheme(storage);
  return THEMES.includes(stored)?stored:'system';
}
const lightDevice=document=>document?.defaultView?.matchMedia?.('(prefers-color-scheme: light)');
export function chooseTheme(choice,{document=globalThis.document,storage=globalThis.localStorage}={}){
  if(choice!=='system')return applyTheme(choice,{document,storage});
  try{storage?.removeItem(THEME_KEY);}catch{}
  return applyTheme(resolveTheme({prefersLight:Boolean(lightDevice(document)?.matches)}),{document,storage,remember:false});
}
// The device may change its mind while the page is open (its evening setting): a page left to the device goes with it.
export function followDeviceTheme({document=globalThis.document,storage=globalThis.localStorage}={}){
  const device=lightDevice(document),follow=()=>{if(themeChoice(storage)==='system')chooseTheme('system',{document,storage});};
  device?.addEventListener?.('change',follow);
  return ()=>device?.removeEventListener?.('change',follow);
}
