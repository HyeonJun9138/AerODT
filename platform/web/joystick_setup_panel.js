// Tuning and assignment of a joystick: the folded group 조이스틱 설정 in the settings, 조종 (manual_flight_panel.js
// settingsRows). Everything it changes is a value in the profile; the profile is what flies the aircraft, so this never
// talks to the session directly. Saving writes it to the browser, keyed by the name of the device, so the same stick
// plugged in next week comes back tuned. It reads the device only while it is open.
import {buildElement} from './dom_builder.js';
import {AXIS_FUNCTIONS, BUTTON_ACTIONS, defaultProfile, loadProfile, saveProfile,
  mapPad, movedAxis, pressedButton, normaliseProfile, selectedPad, loadSelection, saveSelection} from './joystick_profile.js';

const VIEW_KINDS = [['buttons', '버튼 (4방향)'], ['axes', '축 (아날로그)'], ['hat', 'POV (단일 축)'], ['none', '사용 안 함']];
const percent = value => `${Math.round(value * 100)}%`;

export class JoystickSetupPanel {
  constructor({document=globalThis.document,window=globalThis.window,storage,getGamepads,
    onApply=()=>{},onClose=()=>{}}={}) {
    Object.assign(this,{document,window,storage,onApply,onClose});
    this.getGamepads=getGamepads??(()=>{try{return globalThis.navigator?.getGamepads?.()??[];}catch{return [];}});
    this.isOpen=false;this.padIndex=null;this.capture=null;this.frame=null;this.reading=null;
    this.profile=loadProfile('',storage);
    const e=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.e=e;
    const button=(text,onclick,{class:kind='',...extra}={})=>e('button',{type:'button',text,onclick,class:`adt-btn adt-btn--s ${kind}`.trim(),...extra});

    this.device=e('select',{class:'joy-device','aria-label':'조이스틱 장치',
      onchange:()=>this.chooseDevice(this.device.value)});
    this.deviceNote=e('p',{class:'joy-note'});

    this.axisRows=new Map();
    const axisTable=e('div',{class:'joy-rows'});
    for(const [name,label] of AXIS_FUNCTIONS)axisTable.append(this.axisRow(name,label));

    this.viewKind=e('select',{'aria-label':'시야 조작 방식',onchange:()=>{this.profile.view.kind=this.viewKind.value;this.paint();}},
      ...VIEW_KINDS.map(([value,text])=>e('option',{value,text})));
    this.viewSource=e('code',{class:'joy-index',text:'—'});
    this.viewSpeed=e('input',{type:'range',min:'0.2',max:'3',step:'0.1','aria-label':'시야 이동 속도',
      oninput:()=>{this.profile.view.speed=Number(this.viewSpeed.value);this.viewSpeedOut.textContent=`${this.profile.view.speed.toFixed(1)}×`;}});
    this.viewSpeedOut=e('output',{text:'1.0×'});
    this.viewInvert=e('input',{type:'checkbox','aria-label':'시야 상하 반전',
      onchange:()=>{this.profile.view.invertY=Boolean(this.viewInvert.checked);}});
    this.viewLive=e('output',{class:'joy-live',text:'0.00 / 0.00'});
    this.viewDetect=button('자동 감지',()=>this.startCapture({target:'view'}),{class:'joy-detect'});

    // Everything the browser reports, bound or not. Without it the window could
    // only show the four axes it had been told about, so a stick whose axes sit
    // somewhere else looked identical to one that was not reporting at all.
    this.rawAxes=e('div',{class:'joy-raw-axes'});
    this.rawButtons=e('div',{class:'joy-raw-buttons'});
        this.raw=e('details',{class:'joy-rawbox'},e('summary',{text:'장치 입력 값'}),this.rawAxes,this.rawButtons);

    this.buttonList=e('div',{class:'joy-buttons'});
    this.hint=e('p',{class:'joy-hint',hidden:'',text:''});
    this.status=e('p',{class:'joy-status',role:'status',text:''});
    this.confirm=button('확인 및 적용',()=>this.save(),{class:'adt-btn--primary'});

    const section=(title,...nodes)=>e('section',{class:'joy-section'},e('h4',{text:title}),...nodes);
    this.root=e('div',{class:'joy-setup'},
      e('label',{class:'joy-field joy-field--wide'},e('span',{text:'장치'}),this.device),this.deviceNote,this.hint,
      section('축',axisTable),
      section('시야 스위치',
        e('div',{class:'joy-view'},
          e('label',{class:'joy-field'},e('span',{text:'방식'}),this.viewKind),this.viewDetect,this.viewSource,this.viewLive,
          e('label',{class:'joy-field'},e('span',{text:'속도'}),this.viewSpeed,this.viewSpeedOut),
          e('label',{class:'joy-field joy-check'},this.viewInvert,e('span',{text:'상하 반전'})))),
      section('버튼',this.buttonList),this.raw,
      e('footer',{class:'joy-foot'},this.status,button('기본값',()=>this.reset()),button('취소',()=>this.close()),this.confirm));
    this.onConnect=()=>{if(this.isOpen)this.refreshDevices();};
    window?.addEventListener?.('gamepadconnected',this.onConnect);
    window?.addEventListener?.('gamepaddisconnected',this.onConnect);
  }

  axisRow(name,label){
    const e=this.e;
    const fill=e('i',{class:'joy-fill'});
    const bar=e('div',{class:'joy-bar',role:'img','aria-label':`${label} 현재 입력`},e('i',{class:'joy-centre'}),fill);
    const index=e('code',{class:'joy-index',text:'—'});
    const out=e('output',{class:'joy-live',text:'0.00'});
    const invert=e('input',{type:'checkbox','aria-label':`${label} 반전`,
      onchange:()=>{this.profile.axes[name].invert=Boolean(invert.checked);}});
    const dead=e('input',{type:'range',min:'0',max:'40',step:'1','aria-label':`${label} 데드존`,
      oninput:()=>{this.profile.axes[name].deadzone=Number(dead.value)/100;deadOut.textContent=`${dead.value}%`;}});
    const deadOut=e('output',{text:'0%'});
    const expo=e('input',{type:'range',min:'0',max:'90',step:'1','aria-label':`${label} 감도 곡선`,
      oninput:()=>{this.profile.axes[name].expo=Number(expo.value)/100;expoOut.textContent=`${expo.value}%`;}});
    const expoOut=e('output',{text:'0%'});
    // One knob for "it is shaky". Two would be more exact, and nobody would
    // know which of them to move.
    const steady=e('input',{type:'range',min:'0',max:'100',step:'1','aria-label':`${label} 안정화`,
      title:'떨림 억제와 부드럽게 하기: 올릴수록 흔들림 감소, 반응은 약간 느려짐',
      oninput:()=>{this.profile.axes[name].stability=Number(steady.value)/100;steadyOut.textContent=`${steady.value}%`;}});
    const steadyOut=e('output',{text:'0%'});
    const detect=e('button',{type:'button',class:'adt-btn adt-btn--s joy-detect',text:'자동 감지',
      onclick:()=>this.startCapture({target:'axis',name})});
    // The live value and the axis stay in sight; the four values that shape it are behind the row's fold.
    const row=e('details',{class:'joy-row','data-axis':name},
      e('summary',{},e('strong',{text:label.replace(/ \(.*\)$/,''),title:label.match(/ \((.*)\)$/)?.[1]??''}),bar,out,index),
      e('div',{class:'joy-row-set'},detect,
        e('label',{class:'joy-field joy-check'},invert,e('span',{text:'반전'})),
        e('label',{class:'joy-field'},e('span',{text:'데드존'}),dead,deadOut),
        e('label',{class:'joy-field'},e('span',{text:'감도'}),expo,expoOut),
        e('label',{class:'joy-field'},e('span',{text:'안정화'}),steady,steadyOut)));
    this.axisRows.set(name,{row,fill,bar,index,out,invert,dead,deadOut,expo,expoOut,steady,steadyOut});
    return row;
  }

  // Raw, unbound, straight from the device: one bar per axis and one lamp per
  // button, numbered. Moving something and seeing nothing here is the answer to
  // "why is nothing happening" -- the browser is not reading the stick.
  paintRaw(pad){
    const e=this.e,axes=pad?.axes??[],buttons=pad?.buttons??[];
    if(this.rawCount?.[0]!==axes.length||this.rawCount?.[1]!==buttons.length){
      this.rawCount=[axes.length,buttons.length];this.rawCells=null;
      if(!axes.length&&!buttons.length){
        this.rawAxes.replaceChildren(e('p',{class:'joy-note',text:'보고되는 축과 버튼 없음'}));
        this.rawButtons.replaceChildren();
      } else {
        const cells=[];
        this.rawAxes.replaceChildren(...axes.map((_,index)=>{
          const fill=e('i',{class:'joy-fill'}),value=e('output',{class:'joy-live',text:'0.00'});
          cells.push({fill,value});
          return e('div',{class:'joy-raw-axis'},e('code',{text:`A${index}`}),
            e('div',{class:'joy-bar'},e('i',{class:'joy-centre'}),fill),value);
        }));
        const lamps=[];
        this.rawButtons.replaceChildren(...buttons.map((_,index)=>{
          const lamp=e('i',{class:'joy-lamp'});lamps.push(lamp);
          return e('span',{class:'joy-raw-button'},lamp,e('code',{text:`B${index}`}));
        }));
        this.rawCells={axes:cells,buttons:lamps};
      }
    }
    if(!this.rawCells)return;
    this.rawCells.axes.forEach((cell,index)=>{
      const value=Number.isFinite(axes[index])?Math.max(-1,Math.min(1,axes[index])):0;
      cell.value.textContent=value.toFixed(2);
      cell.fill.style.setProperty('left',`${50+Math.min(0,value)*50}%`);
      cell.fill.style.setProperty('width',`${Math.abs(value)*50}%`);
    });
    this.rawCells.buttons.forEach((lamp,index)=>{
      const button=buttons[index];
      const down=typeof button==='object'?Boolean(button?.pressed)||Number(button?.value)>.5:Number(button)>.5;
      lamp.setAttribute('data-on',String(down));
    });
  }
  pads(){return [...(this.getGamepads()??[])].filter(pad=>pad&&pad.connected!==false);}
  // Why the list can be empty, in the order the reasons are likely.
  //
  // The usual one is that the browser has not been told yet: it hides gamepads
  // until one is used on the page. The other is the page itself. Served over
  // plain http to anything but localhost, it is not a 'secure context', and a
  // browser that gates the Gamepad API there shows exactly what a machine with
  // nothing plugged in shows. That silence is worth naming, because then the
  // answer is in the address bar rather than in the cable -- and opening the
  // dashboard from another PC is precisely when it applies.
  emptyReason(){
    const view=this.window,press='조이스틱 연결 후 버튼 한 번 누르기';
    if(view&&typeof view.navigator?.getGamepads!=='function')return '조이스틱 미지원 브라우저, 최신 Chrome, Edge, Firefox 필요';
    if(view?.isSecureContext===false)return `${press}, http 주소(${view.location?.origin??'이 주소'})에서는 막힐 수 있음, https 주소로 접속`;
    return press;
  }
  pad(){return selectedPad(this.pads(),this.padIndex,this.padId);}

  refreshDevices(){
    const e=this.e,pads=this.pads();
    this.device.replaceChildren(...(pads.length
      ?pads.map(pad=>e('option',{value:String(pad.index),text:String(pad.id??`장치 ${pad.index}`).slice(0,54)}))
      :[e('option',{value:'',text:'연결된 장치 없음'})]));
    const current=selectedPad(pads,this.padIndex,this.padId)??pads[0];
    if(current){this.device.value=String(current.index);this.padIndex=current.index;this.padId=current.id;}
    this.deviceNote.textContent=pads.length
      ?''
      :this.emptyReason();
    // This is a draft. No change of device or profile reaches the pilot until confirmation.
    if(current&&current.id&&current.id!==this.profile.deviceId){
      this.profile=loadProfile(current.id,this.storage);
      this.reading=null;this.capture=null;this.showHint('');
    }
    this.buildButtons(current);this.paint();
  }

  chooseDevice(value){
    const index=value===''?null:Number(value);
    this.padIndex=Number.isFinite(index)?index:null;
    this.padId='';
    this.refreshDevices();
  }

  buildButtons(pad){
    const e=this.e,count=Math.max(pad?.buttons?.length??0,this.assignedCount());
    if(this.buttonCount===count&&this.buttonRows)return;
    this.buttonCount=count;this.buttonRows=new Map();
    this.buttonList.replaceChildren(...(count?Array.from({length:count},(_,index)=>{
      const lamp=e('i',{class:'joy-lamp'});
      const select=e('select',{'aria-label':`버튼 ${index} 기능`,onchange:()=>{
        const action=select.value;
        if(action==='none')delete this.profile.buttons[index];else this.profile.buttons[index]=action;
      }},...BUTTON_ACTIONS.map(([value,text])=>e('option',{value,text})));
      const row=e('div',{class:'joy-button','data-button':String(index)},lamp,e('code',{text:`B${index}`}),select);
      this.buttonRows.set(index,{row,lamp,select});
      return row;
    }):[e('p',{class:'joy-note',text:'연결된 장치 없음'})]));
  }
  assignedCount(){const keys=Object.keys(this.profile.buttons??{}).map(Number).filter(Number.isInteger);
    return keys.length?Math.max(...keys)+1:0;}

  // 자동 감지: remember where everything rests, then take the first thing that
  // moves far enough. Waiting for a release afterwards stops one press from
  // being read as the answer to the next question too.
  startCapture(request){
    const pad=this.pad();
    if(!pad){this.say('연결된 장치 없음');return;}
    this.capture={...request,rest:[...(pad.axes??[])],until:Date.now()+8000};
    this.showHint(request.target==='view'
      ?'시야 스위치를 위로 밀거나 누르기 (1/4)'
      :'해당 축을 끝까지 움직이기');
  }
  applyCapture(pad){
    const capture=this.capture;
    if(!capture)return;
    if(Date.now()>capture.until){this.capture=null;this.showHint('');this.say('감지 시간 초과, 자동 감지 다시 누르기');return;}
    const axis=movedAxis(pad,capture.rest);
    if(capture.target==='axis'){
      if(axis==null)return;
      this.profile.axes[capture.name].axis=axis;
      this.capture=null;this.showHint('');this.say(`축 ${axis} 지정`);this.paint();return;
    }
    const directions=['위','아래','왼쪽','오른쪽'];
    const pressed=pressedButton(pad);
    if(capture.releasing){if(pressed==null&&movedAxis(pad,capture.rest)==null)capture.releasing=false;return;}
    if(pressed!=null){
      capture.buttons??=[];
      if(capture.buttons.includes(pressed)){this.showHint('다른 방향 버튼 누르기');return;}
      capture.buttons.push(pressed);capture.until=Date.now()+15000;
      if(capture.buttons.length<4){capture.releasing=true;this.showHint(`놓은 뒤 ${directions[capture.buttons.length]} 방향 누르기 (${capture.buttons.length+1}/4)`);return;}
      this.profile.view.kind='buttons';this.profile.view.buttons=capture.buttons;
      for(const index of capture.buttons)delete this.profile.buttons[index];
      this.capture=null;this.showHint('');this.say(`시야 위/아래/왼쪽/오른쪽 → ${capture.buttons.join(', ')}`);this.paint();return;
    }
    if(axis!=null){
      capture.axes??=[];capture.axes.push({axis,value:pad.axes[axis]});capture.until=Date.now()+15000;
      if(capture.axes.length<4){capture.releasing=true;this.showHint(`중립으로 놓은 뒤 ${directions[capture.axes.length]} 방향 끝까지 밀기 (${capture.axes.length+1}/4)`);return;}
      const [u,d,l,rr]=capture.axes;
      if(capture.axes.every(a=>a.axis===u.axis)){
        this.profile.view.kind='hat';this.profile.view.hat={axis:u.axis,neutral:capture.rest[u.axis],values:capture.axes.map(a=>a.value)};
      }else if(u.axis===d.axis&&l.axis===rr.axis&&u.axis!==l.axis){
        this.profile.view.kind='axes';this.profile.view.axes=[l.axis,u.axis];
        this.profile.view.invertY=u.value>d.value;
      }else{this.capture=null;this.showHint('');this.say('상하/좌우 축 불일치, 중립에서 다시 감지');return;}
      this.capture=null;this.showHint('');this.say('시야 방향 4개 기록, 저장 시 적용');this.paint();
    }
  }

  showHint(text){this.hint.textContent=text;this.hint.hidden=!text;
    if(text)this.hint.removeAttribute('hidden');else this.hint.setAttribute('hidden','');}
  say(text){this.status.textContent=text;}

  // Controls follow the profile, and the live readings follow the device. Both
  // on every frame, so a value changed by 자동 감지 shows without a reload.
  paint(){
    const pad=this.pad();
    this.confirm.disabled=!pad||Boolean(this.capture);
    this.reading=pad?mapPad(pad,this.profile,this.reading):null;
    this.paintRaw(pad);
    for(const [name,row] of this.axisRows){
      const binding=this.profile.axes[name];
      row.index.textContent=binding.axis==null?'—':`축 ${binding.axis}`;
      row.invert.checked=Boolean(binding.invert);
      if(binding.invert)row.invert.setAttribute('checked','');else row.invert.removeAttribute('checked');
      row.dead.value=String(Math.round(binding.deadzone*100));row.deadOut.textContent=percent(binding.deadzone);
      row.expo.value=String(Math.round(binding.expo*100));row.expoOut.textContent=percent(binding.expo);
      row.steady.value=String(Math.round(binding.stability*100));row.steadyOut.textContent=percent(binding.stability);
      const value=this.reading?this.reading.axes[name]:0;
      row.out.textContent=value.toFixed(2);
      // A lever fills from the left; a stick fills from the centre outwards.
      const lever=name==='throttle'&&binding.absolute!==false;
      row.fill.style.setProperty('left',lever?'0%':`${50+Math.min(0,value)*50}%`);
      row.fill.style.setProperty('width',`${(lever?value:Math.abs(value))*(lever?100:50)}%`);
      row.row.setAttribute('data-live',value?'true':'false');
    }
    this.viewKind.value=this.profile.view.kind;
    this.viewSource.textContent=this.profile.view.kind==='hat'?`POV 축 ${this.profile.view.hat?.axis??9}`:this.profile.view.kind==='axes'?`축 ${this.profile.view.axes.join(', ')}`
      :this.profile.view.kind==='buttons'?`위/아래/좌/우 ${this.profile.view.buttons.join(', ')}`:'—';
    this.viewSpeed.value=String(this.profile.view.speed);
    this.viewSpeedOut.textContent=`${this.profile.view.speed.toFixed(1)}×`;
    this.viewInvert.checked=Boolean(this.profile.view.invertY);
    if(this.profile.view.invertY)this.viewInvert.setAttribute('checked','');else this.viewInvert.removeAttribute('checked');
    const view=this.reading?.view??{x:0,y:0};
    this.viewLive.textContent=`${view.x.toFixed(2)} / ${view.y.toFixed(2)}`;
    this.buildButtons(pad);
    for(const [index,row] of this.buttonRows??[]){
      const action=this.profile.buttons?.[index]??'none';
      if(row.select.value!==action)row.select.value=action;
      const down=Boolean(this.reading?.down?.has(index));
      row.row.setAttribute('data-down',String(down));
      row.lamp.setAttribute('data-on',String(down));
    }
    if(pad&&this.capture)this.applyCapture(pad);
  }

  tick(){
    // Changing the settings tab detaches this group without closing the dialog.
    if(this.attached&&!this.root.isConnected){this.close();return;}
    this.paint();this.frame=this.window?.requestAnimationFrame?.(()=>this.tick())??null;
  }

  open(){
    if(this.isOpen)return;
    this.attached=this.root.isConnected;
    const selected=loadSelection(this.storage);
    this.padIndex=selected.index;this.padId=selected.id;
    this.reading=null;
    this.profile=loadProfile(this.pad()?.id??'',this.storage);
    this.isOpen=true;
    this.refreshDevices();
    this.say('확인 후 조종에 적용됩니다');
    if(!this.frame)this.tick();
  }
  close(){
    if(!this.isOpen)return;
    this.isOpen=false;
    if(this.frame!=null)this.window?.cancelAnimationFrame?.(this.frame);
    this.frame=null;this.capture=null;this.showHint('');
    this.onClose();
  }
  save(){
    const pad=this.pad();
    if(!this.isOpen||this.capture)return;
    if(!pad||pad.id!==this.profile.deviceId){this.refreshDevices();return;}
    if(!Number.isFinite(pad.axes?.[this.profile.axes.throttle.axis])){
      this.say('스로틀 축을 확인하세요');return;
    }
    const saved=saveProfile(this.profile,this.storage);
    const kept=saveSelection(pad,this.storage);
    this.say(kept?'저장 완료':'이 브라우저에 저장할 수 없습니다');
    this.onApply(saved,pad);
    this.close();
  }
  reset(){
    this.profile=normaliseProfile(defaultProfile(this.pad()?.id??this.profile.deviceId??''));
    this.buttonCount=null;this.buildButtons(this.pad());this.paint();
    this.say('기본값 복원, 저장 필요');
  }
  destroy(){
    this.close();
    this.window?.removeEventListener?.('gamepadconnected',this.onConnect);
    this.window?.removeEventListener?.('gamepaddisconnected',this.onConnect);
    this.root.remove();
  }
}
