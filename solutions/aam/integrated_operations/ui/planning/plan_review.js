// A compact, north-up sketch of the saved route. This is a drawing of the
// plan's own way and times, independent of terrain, the globe and replay.
import {buildElement,buildSvg} from '../../../../../platform/web/dom_builder.js';
import {clock,metres,roundCorners} from '../../../../../platform/web/flight_plan.js';

function itinerary(document,legs){
  const points=[];
  let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
  for(const leg of legs)for(const point of leg.path??[]){
    const lon=point?.[0],lat=point?.[1];
    if(!Number.isFinite(lon)||!Number.isFinite(lat))continue;
    if(lon===points.at(-1)?.[0]&&lat===points.at(-1)?.[1])continue;
    west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat);
    points.push([lon,lat]);
  }
  if(points.length<2)return null;
  const midY=(south+north)/2,midX=(west+east)/2,cos=Math.cos(midY*Math.PI/180);
  const scale=Math.min(244/((east-west)*cos),58/(north-south));
  if(!Number.isFinite(scale)||scale<=0)return null;
  const route=points.map(([lon,lat])=>[Number((150+(lon-midX)*cos*scale).toFixed(2)),Number((43-(lat-midY)*scale).toFixed(2))]);
  const svg=(tag,props,...children)=>buildSvg(document,tag,props,...children);
  const pin=([cx,cy],letter)=>svg('g',{class:'plan-pin plan-pin-'+letter},
    svg('circle',{cx,cy,r:9}),svg('text',{x:cx,y:cy+3.6,'text-anchor':'middle',text:letter}));
  return svg('svg',{class:'plan-itinerary',viewBox:'0 0 300 86',role:'img','aria-label':'계획 항로, 위쪽이 북쪽, A 출발, B 도착'},
    svg('polyline',{points:route.map(point=>point.join(',')).join(' '),fill:'none',
      'stroke-linejoin':'round','vector-effect':'non-scaling-stroke'}),
    pin(route[0],'A'),pin(route.at(-1),'B'),
    svg('path',{class:'plan-north',d:'M288 6 l4 10 -4 -2 -4 2Z'}),
    svg('text',{x:288,y:26,'text-anchor':'middle',class:'plan-north',text:'N'}));
}

export function planReview(document,{plan,plan_id},run=null){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const totals=plan.totals??{},legs=plan.legs??[];
  const number=(v,render)=>Number.isFinite(v)?render(v):'—';
  const metric=(label,value,format)=>el('div',{},el('dt',{text:label}),el('dd',{text:number(value,format)}));
  const energy=v=>v.toFixed(1)+' kWh',percent=v=>v.toFixed(1)+'%';
  const resultRow=(label,expected,actual,format)=>el('tr',{},el('th',{scope:'row',text:label}),
    el('td',{text:number(expected,format)}),el('td',{text:number(actual,format)}));
  const measures=run?el('table',{class:'plan-result','aria-label':'저장된 계획과 계산 결과 비교'},
    el('thead',{},el('tr',{},...['항목','계획','계산 결과'].map(text=>el('th',{scope:'col',text})))),
    el('tbody',{},
      resultRow('총 경과 시간',totals.duration_s,run.summary?.duration_s,clock),
      resultRow('에너지 소모',totals.energy_kwh,run.totals?.energy_kwh,energy),
      resultRow('착륙 시 배터리',totals.battery_landing_pct,run.totals?.battery_landing_pct,percent))):
    el('dl',{class:'plan-review-measures'},
      metric('예상 총시간',totals.duration_s,clock),metric('공중 이동 거리',totals.air_distance_m,metres),
      metric('예상 에너지 소모',totals.energy_kwh,energy),metric('착륙 시 배터리',totals.battery_landing_pct,percent));
  const stop=(letter,port)=>el('span',{},el('b',{text:letter}),
    el('strong',{text:port?.name||'—'}),port?.gate?el('small',{text:port.gate}):null);
  const vehicle=plan.vehicle??{};
  const passengers=Number.isFinite(vehicle.passengers)?el('span',{text:'탑승 '+vehicle.passengers+'명'}):null;
  return el('section',{class:'plan-section plan-review',tabindex:-1,'aria-label':'저장된 계획'},
    el('div',{class:'plan-review-ends'},stop('A',plan.departure),el('span',{'aria-hidden':'true',text:'→'}),stop('B',plan.arrival)),
    itinerary(document,roundCorners(plan).legs??[]),
    el('div',{class:'plan-review-vehicle'},el('span',{text:vehicle.label||vehicle.id||'—'}),passengers),
    measures,
    el('small',{class:'plan-time-note',text:'총 경과 시간에는 지상 이동과 충전이 포함됩니다.'}),
    el('details',{class:'plan-leg-list'},el('summary',{text:'구간별 예상 시간'}),
      el('ol',{},...legs.map(leg=>el('li',{},el('span',{text:leg.stage_label||leg.stage}),
        el('b',{text:number(leg.duration_s,clock)})))),
      el('p',{text:'사전 허가를 가정한 계획입니다. 실제 계산 결과와 다를 수 있습니다.'}),
      el('small',{class:'plan-source',text:'계획 ID: '+plan_id})));
}
