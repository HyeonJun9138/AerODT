/* Wakes the scene that is written into the page, before its first paint: on the clock of the visit, so that it goes on
   where the page before it stood, and seen when both its pictures can be drawn (scene.js does the same for later ones).
   The sign-in page loads this file; the program's first page carries the function in its own first script. */
function wakeFirstScene(scene){
  var key='aerodt.scene.clock.v1',at=Date.now(),start=at,images=scene.querySelectorAll('img'),left=images.length;
  try{start=Number(sessionStorage.getItem(key));if(!(start>0&&start<=at)){start=at;sessionStorage.setItem(key,String(at));}}catch(error){start=at;}
  scene.style.setProperty('--clock',(start-at)+'ms');
  function drawn(){if(--left===0&&!scene.dataset.ready)scene.dataset.ready=Date.now()-at<220?'now':'whole';}
  for(var i=0;i<images.length;i++)if(images[i].decode)images[i].decode().then(drawn,drawn);else drawn();
}
wakeFirstScene(document.querySelector('.scene'));
