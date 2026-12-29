// What stands over the map: the tools, the open windows, the strips along its edges. As rectangles from the map's upper
// left corner (CSS px), for whatever is written on the map and must stay readable (vertiport_names.js).
const OVER='#camera,.day-strip[data-on=true],.aam-watch>.aw-controls,.aam-watch>:is(aside,footer):not([hidden]),'+
  '#main-workspace,.ww-shell,#scenario-console>:first-child,.aircraft-dashboard[data-open=true],.weather-card';
export function overTheMap(document,canvas){
  const map=canvas.getBoundingClientRect(),boxes=[];
  for(const node of document.querySelectorAll(OVER)){
    if(node.hidden||node.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)continue;
    const {x,y,width,height}=node.getBoundingClientRect();
    if(width>0&&height>0)boxes.push({x:x-map.x,y:y-map.y,width,height});
  }
  return boxes;
}
