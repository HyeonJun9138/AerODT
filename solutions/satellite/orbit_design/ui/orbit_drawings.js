// Small original technical drawings for the design controls. No textures, external assets or timers.
import {PATTERNS} from './constellation_layout.js';

const rad=Math.PI/180;
function plate(s,width,height){
  const sheet=s('svg',{viewBox:`0 0 ${width} ${height}`,class:'od-print','aria-hidden':'true',focusable:'false',
    fill:'none',stroke:'currentColor','stroke-width':1.2,'stroke-linejoin':'round','stroke-linecap':'round'});
  let grid='';
  for(let x=width/2%12;x<width;x+=12)grid+=`M${x} 0V${height}`;
  for(let y=height/2%12;y<height;y+=12)grid+=`M0 ${y}H${width}`;
  sheet.append(s('path',{d:grid,opacity:.13,'stroke-width':.7}),
    s('path',{d:`M7 12V7H12M${width-12} 7h5v5M7 ${height-12}v5h5M${width-12} ${height-7}h5v-5`,opacity:.52}));
  return sheet;
}
function craft(s,x,y,scale=1,turn=0){
  const panel=sign=>s('g',{transform:`scale(${sign} 1)`},
    s('rect',{x:12,y:-6,width:25,height:12,class:'od-ink'}),
    s('path',{d:'M12 0H37M17 -6V6M22 -6V6M27 -6V6M32 -6V6','stroke-width':.65}));
  return s('g',{transform:`translate(${x} ${y}) rotate(${turn}) scale(${scale})`,'stroke-width':1.55},
    s('path',{d:'M-12 0H12M0 -8V-13m-2 0h4M-4 8l-2 5H6L4 8'}),
    panel(-1),panel(1),s('path',{d:'M-8 -6L-4 -10H7L9 -6V7L5 9H-8Z',class:'od-paper'}),
    s('path',{d:'M-8 -6H5L7 -10M5 -6V9M-5 -3H1V4H-5Z',class:'od-ink'}));
}
function mission(s,sheet,id){
  if(id==='custom'){
    sheet.append(s('circle',{cx:84,cy:48,r:29,'stroke-dasharray':'4 4'}),
      s('ellipse',{cx:84,cy:48,rx:62,ry:21,transform:'rotate(-21 84 48)',opacity:.65}),
      s('path',{d:'M84 37V59M73 48H95','stroke-width':2.6}),
      craft(s,129,19,.67,-12),s('circle',{cx:32,cy:76,r:3,fill:'currentColor'}));
    return;
  }
  if(id==='urgent'){
    sheet.append(s('path',{d:'M0 92Q84 51 168 92M19 93Q84 61 149 93',opacity:.5}),
      s('path',{d:'M42 21L22 82L67 72Z',class:'od-ink'}),
      s('path',{d:'M42 21L108 24L139 78','stroke-dasharray':'4 3'}),
      craft(s,42,21,.82,-14),craft(s,108,24,.74,13),
      s('path',{d:'M125 83L136 61L146 83ZM132 67Q122 63 129 56M141 67Q150 62 143 54M31 75H53M42 64V86'}));
    return;
  }
  if(id==='sun'){
    sheet.append(s('circle',{cx:126,cy:30,r:12,class:'od-ink'}),s('path',{d:'M126 9V14M126 46V51M105 30H110M142 30H147M111 15L115 19M137 41L141 45M111 45L115 41M137 19L141 15'}),
      s('path',{d:'M0 86Q68 44 168 82M10 94Q81 53 159 87M110 38L75 65M117 46L97 68',opacity:.65}),
      s('path',{d:'M40 26L56 65L88 63Z',class:'od-ink'}),craft(s,40,26,.92,-24));
    return;
  }
  if(id==='relay'){
    sheet.append(s('path',{d:'M-2 105 Q84 42 170 105 M12 105 Q84 54 156 105',opacity:.52}),
      s('path',{d:'M32 60L76 23L137 54Z','stroke-dasharray':'3 3'}),
      s('path',{d:'M32 60L137 54','stroke-width':2}),
      craft(s,32,59,.69,20),craft(s,78,22,.66,-9),craft(s,136,54,.68,-24));
    return;
  }
  sheet.append(s('path',{d:'M-6 95Q77 40 175 87 M-4 101Q78 48 172 92',opacity:.7}),
    s('path',{d:'M27 101Q49 62 78 66Q96 67 126 101M-3 110Q79 60 169 103 M70 67L65 100',opacity:.4}));
  if(id==='observe'){
    sheet.append(s('path',{d:'M59 28L84 66L128 70Z',class:'od-ink'}),
      s('path',{d:'M-8 51Q73 -7 169 26M58 27L105 69','stroke-dasharray':'3 4',opacity:.62}),
      s('ellipse',{cx:106,cy:69,rx:22,ry:4,transform:'rotate(5 106 69)',class:'od-ink'}),
      craft(s,58,25,1.18,-19),
      s('path',{d:'M106 60V78M95 69H117','stroke-width':1.7}));
  }else{
    sheet.append(s('path',{d:'M52 31L105 54','stroke-dasharray':'3 3'}),
      craft(s,41,23,.92,-10),
      s('path',{d:'M67 24Q69 33 60 39M73 22Q77 36 63 45M80 20Q86 38 66 51'}),
      s('path',{d:'M116 52L108 67L129 70L119 52ZM102 49Q126 65 131 30Z',class:'od-ink'}),
      s('path',{d:'M102 49L102 30L131 30M102 30L118 41M104 70L108 67L129 70L133 74Z'}),
      s('circle',{cx:102,cy:30,r:2,fill:'currentColor'}));
  }
}
// Orthographic projections of a representative shell. Far arcs are drawn before the globe.
function network(s,sheet,item){
  const back=s('g',{opacity:.45,'stroke-dasharray':'2 3'}),front=s('g',{}),dots=s('g',{});
  const world=s('g',{transform:'translate(84 48)'},s('circle',{r:29,class:'od-paper'}),
    s('ellipse',{rx:14,ry:29,opacity:.42}),s('ellipse',{rx:29,ry:8,opacity:.42}),
    s('path',{d:'M-24 -15Q0 -7 24 -15M-24 15Q0 23 24 15M0 -29V29',opacity:.4}));
  const tilt=item.inclination_deg*rad;
  // Exaggerate altitude in the blueprint to keep even the lowest orbit legible.
  const radius=36+10*(item.altitude_km-300)/1700;
  for(let p=0;p<item.planes;p++){
    const node=(25+item.raan_spread_deg*p/item.planes)*rad;
    function point(u){
      const a=Math.cos(u),b=Math.sin(u)*Math.cos(tilt),z=Math.sin(u)*Math.sin(tilt);
      const x=a*Math.cos(node)-b*Math.sin(node),y=a*Math.sin(node)+b*Math.cos(node);
      return [84+radius*x,48-radius*(z*.94-y*.342),y*.94+z*.342];
    }
    let near='',far='';
    let previous=point(0);
    for(let k=1;k<=72;k++){
      const [x,y]=previous;
      previous=point(k*Math.PI/36);
      const [a,b,d]=previous;
      const path=`M${x.toFixed(1)} ${y.toFixed(1)}L${a.toFixed(1)} ${b.toFixed(1)}`;
      if(d>0)near+=path;else far+=path;
    }
    back.append(s('path',{d:far}));
    front.append(s('path',{d:near,'stroke-width':1.5}));
    for(let j=0;j<item.per_plane;j++){
      const [cx,cy,d]=point(2*Math.PI*(j+p*item.phasing/item.planes)/item.per_plane);
      (d>0?dots:back).append(s('circle',{cx,cy,r:2.5,fill:'currentColor',stroke:'var(--od-paper)','stroke-width':.75}));
    }
  }
  sheet.append(back,world,front,dots);
}
export function drawing(s,id,shell){
  const sheet=plate(s,168,96),item=shell??PATTERNS.find(p=>p.id===id);
  if(!item)mission(s,sheet,id);
  else if(id==='cluster'){
    sheet.append(s('path',{d:'M0 51Q74 1 168 29M0 95Q74 45 168 73',opacity:.65}),
      s('path',{d:'M42 29L66 68L132 65L108 21Z','stroke-dasharray':'3 3'}),
      craft(s,42,29,.76,-18),craft(s,108,21,.76,5),craft(s,66,68,.76,-10),craft(s,132,65,.76,8));
  }else network(s,sheet,item);
  return sheet;
}
export function dimension(s,spacing,label,shell){
  const sheet=plate(s,340,86);
  if(!spacing.paired){
    const inset=s('g',{transform:'translate(-20 3) scale(.83)'});
    network(s,inset,shell);
    sheet.append(inset,s('path',{d:'M99 10V76',opacity:.4}));
  }
  const mid=spacing.paired?170:220,half=spacing.paired?170:110;
  const span=spacing.paired?Math.min(122,36+spacing.distance*.08):31+49*Math.sin(spacing.angle*rad/2);
  const a=mid-span,b=mid+span;
  sheet.append(s('path',{d:`M${mid-half} 55Q${mid} -11 ${mid+half} 55`,opacity:.55,'stroke-dasharray':'4 3'}));
  if(spacing.angle===null){sheet.append(craft(s,mid,24,.91));return sheet;}
  const y=22+33*(span/half)**2,tilt=33*span/half;
  sheet.append(craft(s,a,y,.70,-tilt),craft(s,b,y,.70,tilt),
    s('path',{d:`M${a} ${y+11}V63M${b} ${y+11}V63M${a} 58H${b}m-5 -3l5 3l-5 3M${a+5} 55l-5 3l5 3`}),
    s('text',{x:mid,y:77,'text-anchor':'middle',fill:'currentColor',stroke:'none','font-size':13,'font-weight':600,text:label}));
  return sheet;
}
