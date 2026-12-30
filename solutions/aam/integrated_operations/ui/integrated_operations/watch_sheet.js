// The style sheet of the panel 운항 and its parts (operations_watch.css), once on a page, for whichever part comes first.
export function useSheet(document){
  if(document.querySelector?.('link[data-ops-sheet]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=new URL('./operations_watch.css',import.meta.url).href;
  link.setAttribute('data-ops-sheet','');document.head?.append(link);
}
