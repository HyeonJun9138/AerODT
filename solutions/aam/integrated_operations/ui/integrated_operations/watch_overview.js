// Both regions seen from high over the country: a plate for each city and a dot for every aircraft, on the map's own
// places. At that height the usual labels are culled. Nothing here takes a press by itself: the map gives it on
// (globe.setWatchNavigation), so that a drag may begin on a plate.
import {REGIONS,set} from './watch_words.js';

// Port coordinates are relative to the map, the camera controls to the viewport.
export function cityLabelPosition({left,right,cy},width,height,box,available,camera){
  const y=Math.min(box.height-height-8,Math.max(58,cy-height/2));
  const top=box.top+y;
  if(camera?.width&&camera.height&&top<camera.bottom&&top+height>camera.top){
    available=Math.min(available,camera.left-box.left);
  }
  const toRight=right+width+24<=available||left<width+24;
  const x=toRight?right+18:left-width-18;
  return {x:Math.max(6,Math.min(x,available-width-6)),y,side:toRight?'right':'left'};
}

export function watchOverview(document,english){
  const t=(ko,en)=>english?en:ko,cityIds=['seoul','ulsan'];
  const root=document.createElement('div');root.className='watch-overview';root.hidden=true;
  root.innerHTML=`<svg aria-hidden="true">${['surface','aloft'].flatMap(state=>cityIds.map(id=>`<path data-dots="${id}-${state}"/>`)).join('')}</svg>
    ${cityIds.map(id=>`<button type="button" class="watch-city" data-city="${id}">
      <strong>${REGIONS[id][english?1:0]}</strong><span></span><span></span><small></small></button>`).join('')}`;
  const cities=[...root.querySelectorAll('[data-city]')],lines=[...root.querySelectorAll('[data-dots]')];
  function counts(traffic){
    const air={seoul:0,ulsan:0},ground={seoul:0,ulsan:0};
    for(const row of traffic)(row.ground?ground:air)[row.flight.region]++;
    for(const button of cities){
      const id=button.dataset.city;
      set(button.children[1],t('비행 ','Air ')+air[id]);
      set(button.children[2],t('지상 이동 ','Taxi ')+ground[id]);
    }
  }
  function weather(city,text){const plate=cities.find(node=>node.dataset.city===city);if(plate)set(plate.querySelector('small'),text);}
  function dissolve(node){
    if(!node.animate)return;
    const copy=node.cloneNode(true);copy.setAttribute('aria-hidden','true');node.after(copy);
    copy.animate({opacity:[1,0]},{duration:400,easing:'ease',fill:'forwards'}).onfinish=()=>copy.remove();
  }
  function place(globe,day,traffic){
    // A picture held over a change of region keeps the plates that stood on it; they come and go with it.
    if(globe.heldPicture)return;
    const scene=globe.viewer.scene;
    const range=globe.is2D()?globe.range():globe.viewer.camera.positionCartographic.height;
    const visible=!!day.regions?.ulsan&&range>155000&&range<3000000&&!globe.transitioning;
    if(root.hidden===visible){if(!visible)dissolve(root);root.hidden=!visible;}
    if(!visible)return;
    const {C}=globe,box=root.getBoundingClientRect(),canvas=scene.canvas.getBoundingClientRect();
    const project=({lon,lat,alt=0})=>{
      const p=C.SceneTransforms.worldToWindowCoordinates(scene,C.Cartesian3.fromDegrees(lon,lat,alt));
      if(!p)return null;
      // Tenths of a pixel: whole ones would step against a slowly moving map.
      const x=Math.round((p.x+canvas.left-box.left)*10)/10,y=Math.round((p.y+canvas.top-box.top)*10)/10;
      return x<0||y<0||x>box.width||y>box.height?null:{x,y};
    };
    const dots={};
    for(const row of traffic){
      const p=project(row),line=row.flight.region+(row.ground?'-surface':'-aloft');
      if(p)dots[line]=(dots[line]??'')+'M'+p.x+' '+p.y+'h.1';
    }
    const panel=root.parentElement?.dataset?.panel==='open'?root.parentElement.querySelector('.adt-panel'):null;
    const available=panel?panel.getBoundingClientRect().left-box.left:box.width;
    const camera=document.getElementById('camera')?.getBoundingClientRect();
    const labels=[];
    for(const button of cities){
      const points=day.regions[button.dataset.city].ports.map(id=>project(day.ports[id])).filter(Boolean);
      if(button.hidden===!!points.length)button.hidden=!points.length;
      if(!points.length)continue;
      const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
      labels.push({button,left:Math.min(...xs),right:Math.max(...xs),cy:(Math.min(...ys)+Math.max(...ys))/2});
    }
    // Read both label sizes before changing the SVG paths or label styles.
    for(const label of labels){
      const {button}=label;
      label.position=cityLabelPosition(label,button.offsetWidth,button.offsetHeight,box,available,camera);
    }
    // A line for each city: the shadow of a line is worked out over all it spans, and one line for both spanned the
    // country between them (4.6 ms of an integrated graphics chip a picture, 2.3 with these).
    for(const path of lines){
      const d=dots[path.dataset.dots]??'';
      if(path.getAttribute('d')!==d)path.setAttribute('d',d);
    }
    for(const {button,position:{x,y,side}} of labels){
      if(button.dataset.side!==side)button.dataset.side=side;
      const transform='translate('+Math.round(x)+'px, '+Math.round(y)+'px)';
      if(button.style.transform!==transform)button.style.transform=transform;
    }
  }
  // The city under a point of the page, or null.
  function cityAt({x,y}){
    if(root.hidden)return null;
    return cities.find(node=>{
      if(node.hidden)return false;
      const box=node.getBoundingClientRect();
      return x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom;
    })?.dataset.city??null;
  }
  return {root,cities,counts,weather,place,cityAt};
}
