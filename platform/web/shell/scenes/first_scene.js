/* Wakes the scene that is written into the page, before its first paint: moving as the person chose, on the clock of the
   visit, so that it goes on where the page before it stood, and seen when both its pictures can be drawn (scene.js does
   the same for later ones). The sign-in and the update page carry this file; the program's first page has the function in
   its own first script. */
function wakeFirstScene(scene){
  var key='aerodt.scene.clock.v1',at=Date.now(),start=at,images=scene.querySelectorAll('img'),left=images.length;
  /* Not the system's word but the person's, as design_system/motion.js has it, which takes over what is kept here: a
     remote desktop switches the system's animations off, and the first page would stand still. */
  var choice='full',kept=globalThis[Symbol.for('aerodt.screenMotion.first')]=[];
  try{choice=localStorage.getItem('aerodt.motion.v1')||choice;}catch(error){choice='full';}
  function follow(rules){
    for(var n=0;n<rules.length;n++){
      var list=rules[n].media,text=list&&list.mediaText;
      if(text&&/prefers-reduced-motion/.test(text)){
        kept.push([list,text]);
        list.mediaText=text.replace(/\(\s*prefers-reduced-motion\s*:\s*(reduce|no-preference)\s*\)/g,function(clause,asks){
          return (asks==='reduce')===(choice==='reduced')?'(min-width:0px)':'(not (min-width:0px))';});
      }
      if(rules[n].cssRules)follow(rules[n].cssRules);
    }
  }
  try{
    if(choice!=='system'&&matchMedia('(prefers-reduced-motion:reduce)').matches!==(choice==='reduced'))
      for(var s=0;s<document.styleSheets.length;s++)try{follow(document.styleSheets[s].cssRules);}catch(error){}
    /* Read once here: a browser that meets the first paint before it has read the styles lets no scene travel in. */
    getComputedStyle(scene).viewTransitionName;
  }catch(error){}
  try{start=Number(sessionStorage.getItem(key));if(!(start>0&&start<=at)){start=at;sessionStorage.setItem(key,String(at));}}catch(error){start=at;}
  scene.style.setProperty('--clock',(start-at)+'ms');
  function drawn(){if(--left===0&&!scene.dataset.ready)scene.dataset.ready=Date.now()-at<220?'now':'whole';}
  for(var i=0;i<images.length;i++)if(images[i].decode)images[i].decode().then(drawn,drawn);else drawn();
}
/* Come to from another page with this scene: what both have stays, and only the form is new (hosting/account.css). */
addEventListener('pagereveal',function(event){if(event.viewTransition)document.documentElement.dataset.carried='';});
wakeFirstScene(document.querySelector('.scene'));
