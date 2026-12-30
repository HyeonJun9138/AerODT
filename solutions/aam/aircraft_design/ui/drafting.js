// Plan and elevation share the editable aircraft coordinates (metres, +X forward).
import {num} from '../../aircraft_analysis/ui/instruments.js';

export function drawing(d,g,t,side=false,interactive=true,scale=null){
  const rad=Math.PI/180,L=d.length_m,B=d.span_m,W=d.width_m,H=g.height_m,R=d.diameter_m*.5;
  const k=scale??Math.min(376/(side?L+2*R:B+2*R),306/(side?H*2+R:L+R*2));
  const y=x=>-x*k;
  const sag=s=>Math.abs(s)*Math.tan(d.sweep_deg*rad);
  const strip=(s,c,x,a)=>[-1,1].map(dir=>{
    const q=[[0,-.25],[1,-.25],[1,.75],[0,.75]];
    return '<polygon points="'+q.map(([p,e])=>[p*s*k*dir,y(x-p*s*Math.tan(a*rad))+e*c*k*(1.28-.56*p)].join(',')).join(' ')+'"/>';
  }).join('');
  const line=(x1,y1,x2,y2,cl='')=>`<path class="${cl}" d="M${x1} ${y1}L${x2} ${y2}"/>`;
  const text=(x,y,label)=>`<text x="${x}" y="${y}">${label}</text>`;
  const grip=(key,x,y,label,axis)=>interactive?`<g class="fd-grip" data-drag="${key}" data-scale="${k}" aria-label="${label}">
    <title>${label}</title><circle cx="${x}" cy="${y}" r="16" opacity="0"/><circle cx="${x}" cy="${y}" r="6"/>
    ${axis==='x'?line(x-3,y,x+3,y):line(x,y-3,x,y+3)}</g>`:'';
  const dim=(half,ly,offset,xLabel,yLabel)=>line(-half,-166,half,-166)+
    [-half,half].map(x=>line(x,-171,x,-154)+line(x-4,-162,x+4,-170)).join('')+
    text(0,-174,xLabel)+line(-203,-ly+offset,-203,ly+offset)+
    [offset-ly,offset+ly].map(a=>line(-211,a,-190,a)+line(-207,a+4,-199,a-4)).join('')+
    `<g transform="translate(-212 ${offset}) rotate(-90)">${text(0,0,yLabel)}</g>`;
  const motors=g.motors.map(m=>{
    const {x,z}=m,dx=m.pusher?m.disk_up_m:(m.shaft_x_m??0),disk=x+dx;
    const arm=m.pusher?-.39*L:g.wing?g.wing_x_m-sag(m.y):
      Math.abs(x)<1e-5?0:(d.seats ? .118:.21)*L*Math.sign(x);
    if(side){
      if(m.y<0)return '';
      const root=m.pusher ? .184*H:g.wing?g.wing_z_m+Math.abs(m.y)*Math.tan(d.dihedral_deg*rad):(d.seats ? .415:.15)*H;
      const height=m.pusher?z:z+(m.disk_up_m??.11*R);
      const rail=g.wing&&!m.pusher;
      return line(-arm*k,-root*k,-x*k,-(rail?root:z)*k,'fd-arm')+
        (rail?line(-x*k,-root*k,-x*k,-z*k,'fd-arm'):'')+
        line(-x*k,-z*k,-disk*k,-height*k,'fd-arm')+
        (m.pusher?line(-disk*k,-(z+R)*k,-disk*k,-(z-R)*k):line(-(disk-R)*k,-height*k,-(disk+R)*k,-height*k))+
        `<circle cx="${-x*k}" cy="${-z*k}" r="4"/>`;
    }
    return line(g.wing?m.y*k:0,y(arm),m.y*k,y(disk),'fd-arm')+
      (m.pusher?line(-R*k,y(disk),R*k,y(disk),'fd-disk'):
        `<circle class="fd-disk" cx="${m.y*k}" cy="${y(disk)}" r="${R*k}"/>`)+
      `<circle cx="${m.y*k}" cy="${y(x)}" r="4"/>`;
  }).join('');
  const b=B*k*.5,l=L*k*.5,w=W*k*.5,h=H*k*.5,wingY=y(g.wing_x_m),cg=y(g.cg_m);
  const tail=Math.sqrt(d.area_m2*d.tail_ratio*4.1);
  const fin=Math.sqrt(d.area_m2*d.fin_ratio*1.5);
  const tailX=g.tilt_count===8?-.32*L-.98*fin*Math.tan(24*rad):-.39*L;
  const top=(g.wing?strip(B/2,d.area_m2/B,g.wing_x_m,d.sweep_deg)+
    strip(tail/2,tail/4.1,d.shell?-.32*L:tailX,d.shell?19:8):'')+
    `<path d="M0 ${-l} C${-1.48*w} ${-.93*l} ${-1.12*w} ${l*.27} 0 ${l} C${1.12*w} ${l*.27} ${1.48*w} ${-.93*l} 0 ${-l}Z"/>
    <path d="M${-.71*w} ${-.56*l}Q0 ${-.88*l} ${.71*w} ${-.56*l}" fill="none"/>`+motors+
    dim(b,l,0,num(B,2)+' m',num(L,2)+' m')+
    (g.wing?line(-b,wingY,b,wingY,'fd-ref')+grip('wing_pct',-.48*b,wingY,t('주익 위치','Wing station'))+
      grip('span_m',b,wingY+sag(B/2)*k,t('주익 폭','Wingspan'),'x'):'')+
    line(0,cg,42,cg,'fd-ref')+text(56,cg+4,'CG')+grip('cg_pct',0,cg,t('무게중심','CG'))+
    grip('length_m',0,-l,t('동체 길이','Length'));
  const elevation=`<path d="M${-l} 0C${-.8*l} ${-1.6*h} ${-.18*l} ${-h} ${l} ${-.18*h}Q${-.8*l} ${2.4*h} ${-l} 0Z"/>`+
    (g.wing?line(wingY-g.chord_m*k*.25,-g.wing_z_m*k,wingY+.75*g.chord_m*k,-g.wing_z_m*k,'fd-arm')+
    grip('wing_height',wingY,-g.wing_z_m*k,t('주익 높이','Wing height')):'')+
    motors+dim(l,h,0,num(L,2)+' m',num(H,2)+' m')+text(cg,22,'CG')+grip('cg_pct',cg,0,t('무게중심','CG'),'x');
  return `<g transform="translate(240 202)">${line(-211,0,211,0,'fd-ref')}${line(0,-165,0,168,'fd-ref')}${side?elevation:top}</g>`;
}

export function dragged(d,g,key,side,dx,dy,k){
  const delta=side?dx:dy;
  if(key==='wing_height')return d.wing_height-dy/k/g.height_m;
  if(key==='length_m')return d.length_m-2*dy/k;
  if(key==='span_m')return d.span_m+2*dx/k;
  return d[key]+delta*100/k/d.length_m;
}
