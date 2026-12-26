// Step 4 of 설계: one press flies every manoeuvre that fits the aircraft, one after the other, and grades each. A row shows
// its flight again: the aircraft over the ground, and height, speed, power and attitude over the same clock.
import {num,inputs,stages,fold,escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';
import {sampleAt} from '../../aircraft_analysis/ui/studio.js';
import {iconSvg} from '../../../../platform/web/shell/icons.js';
import {ClockGraph} from './step_graph.js';
import {alone,standOf,withAir} from './design_steps.js';

const WINDS=[[0,'맞바람','Headwind'],[90,'우측풍','Wind from the right'],[180,'뒷바람','Tailwind'],[-90,'좌측풍','Wind from the left']];
// Without a tilting drive there is nothing to convert.
export const fitting=(cases,stats)=>cases.filter(id=>stats?.geometry.tilt_count||!['transition','reverse'].includes(id));

export class CheckPage{
  constructor(host,desk){
    Object.assign(this,{host,desk,flights:new Map(),chosen:null,time:0,playing:false});
    this.conditions=withAir({height:20,wind_speed_mps:0,wind_azimuth_deg:0,motor:1},desk);
    const {document,t}=desk;
    this.root=document.createElement('section');this.root.className='fd-two fd-check';
    this.root.innerHTML=`<aside class="fd-card"><header><h2>${t('검증 비행','Verification flight')}</h2><span class="fd-chip" role="status"></span></header>
        <div class="fd-card__body"><table class="fd-table fd-flights"><thead><tr><th>${t('기동','Manoeuvre')}</th><th>${t('결과','Result')}</th>
          <th class="fd-n">${t('최대 자세각','Peak attitude')}</th><th class="fd-n fd-roomy">${t('고도 편차','Height error')}</th><th class="fd-n">${t('소비 전력량','Energy')}</th></tr></thead><tbody></tbody></table>
          <div class="fd-folds"></div></div>
        <footer></footer></aside>
      <div class="fd-replay" data-empty><div class="fd-stage"><dl class="fd-readouts"></dl><span class="fd-reason"></span></div>
        <div class="fd-player"><button type="button" class="adt-btn adt-btn--s adt-icon-btn" data-check="play"></button><b></b>
          <input type="range" min="0" max="1" step="0.1" value="0" data-seek aria-label="${t('재생 시점','Time')}"><output></output></div>
        <div class="fd-graphs"></div></div>`;
    host.append(this.root);
    const opts={signal:desk.signal};
    this.root.addEventListener('click',event=>{
      const act=event.target.closest('[data-check]'),row=event.target.closest('[data-flight]');
      if(act&&!act.disabled)void this[act.dataset.check]();
      else if(row&&!row.disabled)void this.open(row.dataset.flight,true);
    },opts);
    this.root.addEventListener('input',event=>{if(event.target.matches('[data-seek]'))this.seek(event.target.valueAsNumber);},opts);
    this.root.addEventListener('change',event=>this.typed(event.target),opts);
  }
  find(css){return this.root.querySelector(css);}
  get options(){
    const {height,elevation,temp,wind_speed_mps,wind_azimuth_deg,motor}=this.conditions,motors=this.desk.stats?.geometry.motors?.length;
    // A motor the layout of now does not have: the select shows the first one, and that one fails.
    return {height,elevation,temp,wind_speed_mps,wind_azimuth_deg,wind_elevation_deg:0,motor:motor>motors?1:motor};
  }

  show(){
    this.visible=true;
    const {saved}=this.desk;
    if(this.shown!==standOf(this.desk)){
      const sameAircraft=this.aircraft===(saved?.root??null)&&saved;
      this.stands();
      this.running=null;this.now=null;  // flights still under way are of the aircraft as it was
      if(!sameAircraft){this.chosen=null;this.conditions.motor=1;}
      this.flights.clear();this.trial=null;this.playing=false;
      this.recall();
      const flown=[...this.flights].filter(([,flight])=>!flight.stale).map(([id])=>id),best=flown.includes(this.chosen)?this.chosen:flown[0];
      this.paint();
      if(best)void this.open(best,false);else this.stand();
    }else this.paint();
    if(this.playing)this.run();
  }
  hide(){this.visible=false;}
  stands(){this.shown=standOf(this.desk);this.aircraft=this.desk.saved?.root??null;}
  destroy(){for(const graph of this.graphs??[])graph.stop();this.stage?.destroy();}

  // The newest kept flight of every manoeuvre. `stale`: flown with another shape, model or controller than it has now.
  recall(){
    const {tests,stats,book}=this.desk,dirty=this.desk.marks?.check==='again';
    for(const id of fitting(book.cases,stats)){
      const rows=tests.filter(row=>row.case===id),row=rows.find(r=>r.current)??rows[0];
      if(row)this.flights.set(id,{result:row.result,options:row.options,stale:dirty||!row.current});
    }
  }

  // ---- flying
  start(){
    const {desk}=this;
    return alone(this,async mine=>{
      const run=this.running;
      this.playing=false;
      if(!await desk.keep()||this.running!==run)return;
      this.stands();this.flights.clear();
      // The design, its revision and the conditions of the press hold to the last flight, whatever is drawn meanwhile.
      const {saved,book,stats}=desk,design={...desk.design},{options}=this;
      try{
        for(const [index,id] of fitting(book.cases,stats).entries()){
          this.now=id;this.paint();
          const flight=await desk.ask('trial',{design,options:{...options,case:id},id:saved.id});
          if(!mine())return;
          this.flights.set(id,{result:flight.result,options,trial:flight});
          if(index===0){this.chosen=id;this.load(flight);}
        }
      }finally{if(this.running===run)this.now=null;}
      await desk.records();
      if(mine()){this.playing=true;this.run();}
    });
  }
  // A kept flight comes without its course: it is flown once more under the same conditions, and not kept twice. One of the
  // aircraft before its last change cannot be flown again: its numbers stand in the table, 다시 검증 is the way on.
  async open(id,play){
    const {desk}=this,flight=this.flights.get(id),here=()=>this.flights.get(id)===flight&&this.shown===standOf(desk);
    if(!flight||flight.stale||this.running)return;
    this.chosen=id;this.paintRows();
    if(!flight.trial){
      try{
        const trial=await desk.ask('trial',{design:desk.design,options:{...this.options,...flight.options,case:id}});
        if(!here())return;
        flight.trial=trial;
      }catch(error){if(here()&&!desk.signal.aborted&&error.name!=='AbortError')desk.say(error.message,true);return;}
    }
    if(this.chosen!==id)return;
    this.load(flight.trial);
    this.playing=play;this.paintPlayer();if(play)this.run();
  }

  // ---- the replay
  async stand(){
    // Before the first flight the aircraft stands on its spot.
    await this.aircraftOnStage();
    this.paintPlayer();this.paintGraphs();this.paintReadouts();
    this.stage?.rest();
  }
  async aircraftOnStage(){
    const {desk}=this,{design,stats}=desk,model=JSON.stringify(design);
    if(this.stage===undefined){
      this.stage=null;
      this.opening=import('./design_replay.js').then(({DesignReplay})=>{
        try{this.stage=new DesignReplay(this.find('.fd-stage'));}catch{this.stage=null;this.find('.fd-stage').dataset.flat='';}
      }).catch(()=>{});
    }
    await this.opening;
    if(!this.stage||!stats||this.model===model)return;  // without its numbers it is still being opened, and comes again
    this.model=model;
    try{
      const bytes=await desk.ask('preview',{design});
      if(this.model===model)await this.stage.load(bytes,design,stats);
    }catch(error){if(this.model===model)this.model=null;if(error.name!=='AbortError'&&!desk.signal.aborted)desk.say(error.message,true);}
  }
  load(trial){
    this.trial=trial;this.time=0;
    this.paintPlayer();this.paintGraphs();this.seek(0);
    void this.aircraftOnStage().then(()=>{if(this.trial===trial&&!this.desk.signal.aborted){this.stage?.course(trial);this.pose(0);}});
  }
  play(){
    if(!this.trial)return;
    if(this.time>=this.trial.result.duration_s)this.time=0;
    this.playing=!this.playing;this.paintPlayer();if(this.playing)this.run();
  }
  run(){
    const {window}=this.desk;
    if(this.frame||!this.visible)return;
    let last=null;
    const tick=now=>{
      this.frame=0;
      if(!this.playing||!this.visible||!this.trial||this.desk.signal.aborted)return;
      const dt=last==null?0:Math.min(.1,(now-last)/1000);last=now;
      // A short hover in its own time; the long mission in about half a minute.
      const length=this.trial.result.duration_s,rate=Math.max(1,Math.min(4,length/30));
      this.time=Math.min(length,this.time+dt*rate);
      this.pose(dt);
      if(this.time>=length){this.playing=false;this.paintPlayer();return;}
      this.frame=window.requestAnimationFrame(tick);
    };
    this.frame=window.requestAnimationFrame(tick);
  }
  seek(time){
    if(!this.trial)return;
    this.time=Math.max(0,Math.min(this.trial.result.duration_s,time));
    this.pose(0);
  }
  pose(dt){
    const {trial,time}=this;
    if(!trial)return;
    const sample=sampleAt(trial,time);
    this.stage?.pose(sample,dt);
    this.paintReadouts(sample);
    for(const graph of this.graphs??[])graph.clock(time);
    const slider=this.find('[data-seek]');
    if(this.desk.document.activeElement!==slider||this.playing)slider.value=time;
    this.find('.fd-player output').textContent=num(time,1)+' / '+num(trial.result.duration_s,1)+' s';
  }

  // ---- conditions
  typed(field){
    const key=field.dataset.condition;
    if(!key)return;
    if(field.value===''||!field.validity.valid){field.value=this.conditions[key];return;}
    this.conditions[key]=Number(field.value);
    this.paintState();this.desk.paint();
  }

  // ---- drawing
  // A page nobody sees is drawn when it is shown.
  paint(){
    if(!this.visible)return;
    this.paintRows();this.paintState();this.paintFolds();this.paintPlayer();this.desk.paint();
  }
  same(options){
    const now=this.options;
    return Object.keys(now).every(key=>key==='motor'||(options?.[key]??({temp:15,height:20}[key]??0))===now[key]);
  }
  paintState(){
    const {t,stats,book}=this.desk,cases=fitting(book.cases,stats),flights=cases.map(id=>this.flights.get(id)).filter(Boolean);
    const passed=flights.filter(f=>f.result.passed).length,stale=flights.some(f=>f.stale),other=flights.some(f=>!this.same(f.options));
    this.find('.fd-card h2').textContent=flights.length&&!this.running?t('통과','Passed')+' '+passed+'/'+flights.length:t('검증 비행','Verification flight');
    const chip=(tone,text,busy)=>`<span class="adt-chip" data-tone="${tone}"${busy?' data-busy':''}>${text}</span>`;
    const ready=stats?.ready!==false,short=t('설계 조건 미충족','Design limits not met');
    this.find('.fd-chip').innerHTML=this.running?chip('info',t('시험 중','Testing')+' '+(cases.indexOf(this.now)+1)+'/'+cases.length,true):
      !ready?chip('caution',short):stale||other&&flights.length?chip('caution',t('다시 검증','Verify again')):'';
    const again=flights.length>0;
    const html=`<button type="button" class="adt-btn${!again||stale||other?' adt-btn--primary':''}" data-check="start"${this.running||!ready||!book.can_save?' disabled':''}${
      ready?'':` title="${short}"`}>${iconSvg(again?'redo':'play',{size:16})}${again?t('다시 검증','Verify again'):t('검증 시작','Start verification')}</button>`;
    this.wants=html.includes('adt-btn--primary');
    const foot=this.find('footer');
    if(foot.dataset.text!==html){foot.dataset.text=html;foot.innerHTML=html;}
  }
  paintRows(){
    const {t,stats,book}=this.desk,names=stages(t);
    names.oei=t('모터 고장','Motor failure');
    // One unit in the whole column: a small drone spends watt hours.
    const most=Math.max(0,...[...this.flights.values()].map(f=>f.result.energy_wh)),small=most<1000;
    const energy=wh=>small?num(wh,most<100?1:0)+' Wh':num(wh/1000,2)+' kWh';
    this.find('tbody').innerHTML=fitting(book.cases,stats).map(id=>{
      const flight=this.flights.get(id),r=flight?.result,flying=this.running&&this.now===id,opens=flight&&!flight.stale&&!this.running;
      const verdict=flying?'<span class="fd-spin"></span>':r?`<span class="fd-verdict" data-passed="${r.passed}">${r.passed?t('통과','Pass'):t('미달','Fail')}</span>`:'';
      return `<tr data-flight="${id}"${opens?' data-open':''}${this.chosen===id&&flight?' aria-selected="true"':''}${flight?.stale?' data-stale':''}>
        <th scope="row"><button type="button"${opens?'':' disabled'}>${names[id]}</button></th><td>${verdict}</td>
        <td class="fd-n">${r?num(r.max_deg,1)+'°':''}</td><td class="fd-n fd-roomy">${r?num(r.rms_m,2)+' m':''}</td>
        <td class="fd-n">${r?energy(r.energy_wh):''}</td></tr>`;
    }).join('');
  }
  paintFolds(){
    const {t,stats}=this.desk,labels=inputs(t),box=this.find('.fd-folds'),motors=stats?.geometry.motors??[];
    const c=this.conditions,text=[motors.length,this.running,c.elevation,c.temp].join(':');
    if(this.folds===text)return;
    this.folds=text;
    const off=this.running?' disabled':'';
    const field=(key,name,unit,low,high,step)=>`<label class="fd-field"><span>${name}</span><span><input class="adt-input adt-input--s" type="number" inputmode="decimal" data-condition="${key}"
      min="${low}" max="${high}" step="any" value="${c[key]}"${off}><small>${unit}</small></span></label>`;
    const pick=(key,name,rows)=>`<label class="fd-field"><span>${name}</span><span><select class="adt-select adt-select--s" data-condition="${key}"${off}>${rows.map(([value,word])=>
      `<option value="${value}"${value===c[key]?' selected':''}>${word}</option>`).join('')}</select></span></label>`;
    const place=(m,i)=>'M'+(i+1)+', '+(m.pusher?t('푸셔','Pusher'):(m.x>0?t('전방','Front'):t('후방','Rear'))+' '+(m.y>0?t('우측','right'):t('좌측','left')));
    box.innerHTML=fold('conditions',t('조건','Conditions'),field('height',labels.height[0],'m',5,90)+field('elevation',labels.elevation[0],'m',0,4500)+
      field('temp',labels.temp[0],'°C',-30,50)+field('wind_speed_mps',t('바람','Wind'),'m/s',0,14)+
      pick('wind_azimuth_deg',t('풍향','Wind direction'),WINDS.map(([value,ko,en])=>[value,t(ko,en)]))+
      pick('motor',t('고장 모터','Failed motor'),motors.map((m,i)=>[i+1,place(m,i)])));
    // Open beside the stage; one under the other (a phone) the flight comes first. A press is remembered.
    const part=box.querySelector('details');
    this.unfolded??=!this.desk.window?.matchMedia?.('(max-width:800px)')?.matches;
    part.open=this.unfolded;part.ontoggle=()=>{if(part.isConnected)this.unfolded=part.open;};
  }
  paintPlayer(){
    const {t}=this.desk,names=stages(t),player=this.find('.fd-player'),button=player.querySelector('button');
    names.oei=t('모터 고장','Motor failure');
    const word=this.playing?t('일시정지','Pause'):t('재생','Play');
    button.innerHTML=iconSvg(this.playing?'pause':'play',{size:16});button.title=word;button.setAttribute('aria-label',word);
    button.disabled=!this.trial;
    const slider=player.querySelector('input');
    slider.disabled=!this.trial;slider.max=this.trial?.result.duration_s??1;
    player.querySelector('b').textContent=this.trial?names[this.trial.case]:t('시험 전','Not flown yet');
    if(!this.trial){player.querySelector('output').textContent='';slider.value=0;}
    const why=this.trial&&!this.trial.result.passed?reasons(t)[this.trial.result.reason]??t('기준 초과','Limit exceeded'):'';
    this.find('.fd-reason').innerHTML=why?`<span class="adt-chip" data-tone="danger">${esc(why)}</span>`:'';
  }
  paintReadouts(f){
    const {t}=this.desk,names=stages(t),box=this.find('.fd-readouts');
    const rows=f?[[t('고도','Height'),num(f.altitude_m,1)+' m'],[t('속도','Speed'),num(f.speed_mps,1)+' m/s'],[t('출력','Power'),num(f.power_kw,f.power_kw<10?1:0)+' kW'],
      [t('단계','Phase'),names[f.stage]??'']]:[];
    if(box.childElementCount!==rows.length)box.innerHTML=rows.map(([name])=>`<div><dt>${name}</dt><dd></dd></div>`).join('');
    rows.forEach(([,value],i)=>{const node=box.children[i].lastElementChild;if(node.textContent!==value)node.textContent=value;});
  }
  paintGraphs(){
    const {t,document}=this.desk,{trial}=this,pane=this.find('.fd-graphs');
    this.find('.fd-replay').toggleAttribute('data-empty',!trial);
    if(!trial){for(const graph of this.graphs??[])graph.stop();this.graphs=null;pane.replaceChildren();return;}
    const x=trial.frames.map(f=>f.time_s),column=key=>trial.frames.map(f=>f[key]);
    const spec=(title,unit,series,digits=1)=>({title,kind:'lines',x:{label:t('시간','Time')+' (s)',name:t('시간','Time'),unit:'s',digits:1},
      y:{label:title+' ('+unit+')',name:title,unit,digits},series:series.map(([name,tone,key,quiet])=>({name,tone,quiet,x,y:column(key)}))});
    const goal=t('목표','Target'),flown=t('비행','Flown');
    const specs=[spec(t('고도','Height'),'m',[[goal,'target','target_m',true],[flown,'after','altitude_m']]),
      spec(t('속도','Speed'),'m/s',[[goal,'target','target_mps',true],[flown,'after','speed_mps']]),
      spec(t('출력','Power'),'kW',[[t('출력','Power'),'after','power_kw']]),
      spec(t('자세','Attitude'),'°',[[t('롤','Roll'),'before','roll_deg'],[t('피치','Pitch'),'after','pitch_deg']])];
    if(this.graphs){specs.forEach((s,i)=>this.graphs[i].draws(s));return;}
    this.graphs=specs.map(s=>new ClockGraph(document,s,{seek:time=>{this.playing=false;this.paintPlayer();this.seek(time);}}));
    pane.replaceChildren(...this.graphs.map(graph=>graph.node));
  }
}

export const reasons=t=>({attitude:t('자세 한계 초과','Attitude limit'),battery:t('배터리 소진','Battery empty'),lift:t('이륙 실패','Takeoff failed'),
  impact:t('높은 접지 속도','Hard touchdown'),height:t('고도 오차','Altitude error'),speed:t('순항 속도 이탈','Cruise speed error'),
  position:t('경로 이탈','Position error'),settling:t('접지 미완료','No touchdown'),control:t('방향 유지 실패','Heading deviation'),
  touch:t('예상 밖 접지','Unexpected touchdown')});
