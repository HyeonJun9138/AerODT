// A long-running server can serve current modules to a tab that still has an
// older cached index.html. Load the matching shell styles before wiring the UI.
export const SHELL_STYLES=[
  '/static/styles.css?v=20261119-surfaces',
  '/static/window_workspace.css?v=20260929-uam-gui-repair-1',
  '/static/main_workspace.css?v=20261123-sheet-1',
];

export function ensureShellStyles(document,urls=SHELL_STYLES){
  const base=document.baseURI??'http://localhost/';
  return Promise.all(urls.map(url=>{
    const desired=new URL(url,base);
    const existing=[...document.querySelectorAll('head link[rel="stylesheet"]')]
      .find(link=>new URL(link.getAttribute('href'),base).pathname===desired.pathname);
    // The server rewrites current sheets to the hash of the bytes it serves.
    // Restoring the old revision hint would fetch the entire tree a second time.
    if(existing){
      const linked=new URL(existing.getAttribute('href'),base);
      if(linked.href===desired.href||linked.origin===desired.origin&&/^\?h=[a-f0-9]{12}$/.test(linked.search))return Promise.resolve();
    }
    const link=existing??document.createElement('link');
    if(!existing){link.rel='stylesheet';document.head.append(link);}
    return new Promise((resolve,reject)=>{
      link.onload=()=>{link.onload=link.onerror=null;resolve();};
      link.onerror=()=>{link.onload=link.onerror=null;reject(new Error(`화면 스타일 수신 실패: ${desired.pathname}`));};
      link.href=url;
    });
  }));
}
