import {btn,num,smart,escapeText as esc} from './instruments.js';

export const differs=(a,b)=>Object.keys(a).some(k=>typeof a[k]==='number'&&Math.abs(a[k]-b[k])>1e-7);
export const isStudy=review=>['optimize','suggest'].includes(review?.kind);
export const canApply=review=>review?.kind!=='optimize'||review.data?.after?.feasible===true;
const secondLabel=v=>canApply(v.review)?v.t('추천','Proposed'):v.t('검토안','Candidate');
export const hasProposal=v=>!!v.review?.data?.design&&differs(v.d,v.review.data.design);

// Both projections share a scale, origin and axis. The dimensions come from
// the actual designs, not the nominal preset or an independently fitted image.
function plan(d,scale,showCG,stations){
  const w=d.width_m*scale/2,l=d.length_m*scale;
  const center=70,root=(d.wing_pct/100-.5)*l+center;
  const g=(d.cg_pct/100-(d.area_m2?.5:.43))*l+center;
  let surfaces='';
  if(d.area_m2){
    const chord=d.area_m2/d.span_m*scale,half=d.span_m/2*scale;
    const wing=(span,c,sweep,y)=>[-1,1].map(sign=>{
        const points=[];
        for(const [s,edge] of [[0,-.25],[1,-.25],[1,.75],[0,.75]]){
          const xi=74+sign*s*span,yi=y+s*span*Math.tan(sweep*Math.PI/180)+edge*c*(1.28-.56*s);
          points.push(xi.toFixed(2)+','+yi.toFixed(2));
        }
        return `<polygon points="${points.join(' ')}"/>`;
      }).join('');
    const h=Math.sqrt(d.area_m2*d.tail_ratio*4.1)*scale;
    surfaces=wing(half,chord,d.sweep_deg,root)+wing(h/2,h/4.1,8,center+.39*l);
  }else{
    const n=d.airframe==='hexarotor-x'?6:4;
    // Use the metrology of the actual arms. A proposal only changes the
    // rotor diameter for wingless layouts, not the attachment coordinates.
    surfaces=stations.slice(0,n).map(([forward,right])=>{
      const x=74+right*scale,y=center-forward*scale;
      return `<line x1="74" y1="70" x2="${x}" y2="${y}"/><circle cx="${x}" cy="${y}" r="${d.diameter_m*scale/2}"/>`;
    }).join('');
  }
  return `<svg aria-hidden="true" viewBox="0 0 148 132">
    <path class="fl-grid" d="M4 70H144M74 4V128"/>
    <g>${surfaces}<ellipse cx="74" cy="70" rx="${w}" ry="${l/2}"/></g>
    ${showCG?`<circle cx="74" cy="${g}" r="2.8"/>`:''}
    </svg>`;
}

export function designSheets(v){
  const {t,d,review:{data,kind,after}}=v;
  const ai=kind==='optimize';
  const rows=[d,data.design];
  const scale=116/Math.max(...rows.flatMap(item=>[item.length_m,item.span_m+(item.area_m2?0:item.diameter_m)]));
  const titles=[t('현재','Current'),secondLabel(v)];
  return `<div class="fl-plans">${rows.map((a,i)=>{
    const summary=i?data.after:data.before;
    const value=ai?'L/D '+num(summary.ld,2):smart(summary.range_km)+' km';
    const label=esc(titles[i]+' · '+value);
    return btn('compare:'+(i?'after':'before'),`<b>${label}</b>${plan(a,scale,ai,summary.stations??v.stats.geometry.motors.map(m=>[m.x,m.y]))}<small>${smart(a.span_m)} m</small>`,
      '', '', `aria-pressed="${Boolean(after)===!!i}" ${v.designRoom||v.stage?.proposal?'':'disabled'}`);
  }).join('')}</div>`;
}

export function compareBar(v){
  const {t,review:{after,kind,data}}=v;
  const ai=kind==='optimize';
  const buttons=[['before',t('현재','Current')],['after',secondLabel(v)]];
  return `<div class="fl-pair">${buttons.map(([k,label],i)=>{
    const m=data[k],value=ai?'L/D '+num(m.ld,2):smart(m.range_km)+' km';
    return btn('compare:'+k,label+' · '+value,'','',`aria-pressed="${!!i===after}"`);
  }).join('')}</div>`+
    `<div class="fl-footnote"><span>${t('같은 시점과 축척','Same camera and scale')}</span><span>${t('적용 전 미리보기','Preview only')}</span></div>`;
}
