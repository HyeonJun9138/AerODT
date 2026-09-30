// A long-running server can serve current modules to a tab that still has an
// older cached index.html. Load the matching shell styles before wiring the UI.
export const SHELL_STYLES=[
  '/static/styles.css?v=20260930-place-align-2',
  '/static/window_workspace.css?v=20260929-uam-gui-repair-1',
  '/static/main_workspace.css?v=20260929-uam-gui-tall-1',
];

export function ensureShellStyles(document,urls=SHELL_STYLES){
  const base=document.baseURI??'http://localhost/';
  return Promise.all(urls.map(url=>{
    const desired=new URL(url,base);
    const existing=[...document.querySelectorAll('head link[rel="stylesheet"]')]
      .find(link=>new URL(link.getAttribute('href'),base).pathname===desired.pathname);
    if(existing?.getAttribute('href')===url)return Promise.resolve();
    const link=existing??document.createElement('link');
    if(!existing){link.rel='stylesheet';document.head.append(link);}
    return new Promise((resolve,reject)=>{
      link.onload=()=>{link.onload=link.onerror=null;resolve();};
      link.onerror=()=>{link.onload=link.onerror=null;reject(new Error(`화면 스타일을 불러오지 못했습니다: ${desired.pathname}`));};
      link.href=url;
    });
  }));
}
