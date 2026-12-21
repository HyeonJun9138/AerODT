import {StudioKit} from '../studio_kit.js';

// 규칙 설계: the simulator's own PSU rules, a group at a time, with the settings each rule reads.
// The state chip, 변경 취소 and the save action stand at the end of the studio's bar (`tools`, DESIGN.md "바깥과 안"), in
// the order every page of the frame keeps there: the state, then the actions, the main one last. There is no panel
// button before them, so no divider. The groups are the docked column (`side`) and the pane holds the rules only.
export class SimulatorRulebook extends StudioKit {
  constructor({document, policy, side, pane, save, tools=null}) {
    super();
    Object.assign(this, {document, policy, side, pane, save});
    this.parameters = new Map(policy.parameters.map(parameter => [parameter.id, parameter]));
    this.saved = {...policy.values};
    this.draft = {...this.saved};
    this.selected = policy.groups[0].id;
    this.pending = false;
    this.notice = null;
    this.statusText = this.h('span');
    this.status = this.h('span', {class:'adt-chip adt-chip--fit pl-status',role:'status',hidden:true}, this.statusText);
    this.saveButton = this.button('시뮬레이터 설정 저장', {icon:'save',primary:true,
      title:'시뮬레이터 PSU 설정 저장, 다음에 불러오는 시뮬레이션부터 적용',onclick:() => void this.commit()});
    this.saveButton.className += ' pl-save';
    this.saveButton.setAttribute('aria-label', '시뮬레이터 설정 저장');
    this.revertButton = this.button('변경 취소', {quiet:true,title:'저장한 값으로 되돌리기',onclick:() => {
      this.draft = {...this.saved};
      this.notice = null;
      this.updateControls();
    }});
    tools?.append(this.status, this.revertButton, this.saveButton);
    this.render();
  }

  select(id) {
    this.selected = id;
    this.render();
    this.pane.scrollTop = 0;
    const active = this.side.querySelector(`[data-psu-group="${id}"]`);
    (active?.getClientRects().length ? active : this.side.querySelector('select'))?.focus();
  }

  changes() {
    return Object.fromEntries(Object.entries(this.draft).filter(([id, value]) => value !== this.saved[id]));
  }

  updateControls() {
    const changed = Object.keys(this.changes()).length > 0;
    this.saveButton.disabled = this.pending || !changed;
    this.revertButton.disabled = this.pending || !changed;
    const [text, tone, title] = this.pending ? ['저장 중', 'info'] : this.notice ?? (changed ? ['저장하지 않은 변경', 'caution'] : ['', '']);
    this.statusText.textContent = text;
    this.status.hidden = !text;
    this.status.dataset.tone = tone;
    this.status.title = title ?? text;
    for (const field of this.pane.querySelectorAll('[data-psu-setting]')) {
      field.disabled = this.pending;
      const value = this.draft[field.dataset.psuSetting];
      if (field.getAttribute('role') === 'switch') field.setAttribute('aria-checked', String(value === true));
      else field.value = field.dataset.psuScale ? String(value * Number(field.dataset.psuScale)) : String(value);
    }
    for (const card of this.pane.querySelectorAll('[data-gate-mode]')) {
      const active = card.dataset.gateMode === String(this.draft.assign_gate_after_touchdown);
      const mode = card.querySelector('.pl-native-mode');
      mode.textContent = active ? '선택한 배정 방식' : '다른 배정 방식';
      mode.dataset.tone = active ? 'info' : 'idle';
      card.dataset.active = String(active);
    }
  }

  async commit() {
    const changes = this.changes();
    if (this.pending || !Object.keys(changes).length) return;
    this.pending = true;
    this.updateControls();
    try {
      const response = await this.save(changes);
      this.saved = Object.fromEntries([...this.parameters.keys()].map(key => [key, response.values.psu[key]]));
      this.draft = {...this.saved};
      this.notice = ['저장됨', 'ok', '저장됨, 다음에 불러오는 시뮬레이션부터 적용'];
    } catch (error) {
      // One short line; a message that is not the server's own Korean words goes to the tooltip only.
      const detail = String(error?.message ?? '').trim();
      this.notice = [/[가-힣]/.test(detail) ? `저장 실패: ${detail}` : '저장 실패', 'danger', detail ? `저장 실패: ${detail}` : '저장 실패'];
    } finally {
      this.pending = false;
      this.updateControls();
    }
  }

  // A setting a rule reads: on/off as a switch, a number with its unit.
  condition(item) {
    const h = this.h.bind(this);
    const parameter = this.parameters.get(item.parameter);
    let control = null;
    if (parameter) {
      const {id, min, max, step, unit, label, kind} = parameter;
      const update = value => {
        this.draft[id] = value;
        this.notice = null;
        this.updateControls();
      };
      if (kind === 'choice') {
        control = this.dropdown(Object.entries(parameter.choices).map(([id, label]) => ({id, label})),
          this.draft[id], update, label);
      } else if (kind === 'toggle') {
        control = h('button', {type:'button',class:'adt-switch',role:'switch','aria-label':label,title:label,
          'aria-checked':String(this.draft[id] === true),onclick:() => update(!(this.draft[id] === true))}, h('i', {}));
      } else {
        const ratio = unit === '비율';
        const scale = ratio ? 100 : 1;
        control = this.numberInput(this.draft[id] * scale, {min:min * scale,max:max * scale,
          step:step * scale,label,onChange:value => update(value / scale)});
        control.dataset.psuScale = String(scale);
      }
      control.dataset.psuSetting = id;
      if (unit) control = h('span', {class:'pl-native-value'}, control, h('span', {text:unit === '비율' ? '%' : unit}));
    }
    return h('li', {class:'pl-native-condition'}, h('span', {class:'pl-native-subject',text:item.subject}),
      h('span', {class:'pl-native-comparison',text:item.comparison}), control);
  }

  render() {
    const h = this.h.bind(this);
    const selected = this.policy.groups.find(group => group.id === this.selected);
    const groups = this.policy.groups;
    this.side.replaceChildren(h('h2', {class:'pl-side__title',text:'판단 상황'}),
      h('div', {class:'pl-situations'}, ...groups.map(group => h('button', {class:'pl-situation',type:'button',
        dataset:{psuGroup:group.id},'aria-pressed':String(group.id === this.selected),onclick:() => this.select(group.id)},
        h('span', {class:'pl-situation__title',text:group.label})))),
      h('label', {class:'pl-situation-picker'}, h('span', {text:'판단 상황'}),
        this.dropdown(groups,this.selected,id => this.select(id),'기존 PSU 판단 상황')));
    // The group is named by the list on the left; the pane starts with its first rule.
    const cards = selected.rules.map((rule,index) => h('article', {class:'pl-native-rule',
      dataset:{psuRule:rule.id,...(rule.mode === null ? {} : {gateMode:String(rule.mode)})}},
      h('header', {class:'pl-native-rule__head'}, h('span', {class:'pl-rule__index',text:String(index+1)}),
        h('h3', {text:rule.title}), rule.mode === null ? null : h('span', {class:'adt-chip pl-native-mode'})),
      h('div', {class:'pl-native-rule__body'},
        h('section', {class:'pl-native-if'}, h('h4', {text:{all:'조건',any:'조건 (하나 이상 해당)',cases:'운항 순서별 조건'}[rule.match]}),
          h('ul', {}, ...rule.conditions.map(item => this.condition(item)))),
        h('div', {class:'pl-native-actions'},
          h('div', {class:'pl-native-then'}, h('h4', {text:'조건 충족 시'}), h('p', {text:rule.action})),
          rule.otherwise ? h('div', {class:'pl-native-then pl-native-then--else'},
            h('h4', {text:'그 외에는'}), h('p', {text:rule.otherwise})) : null))));
    this.pane.replaceChildren(h('div', {class:'pl-native-chart','aria-label':selected.label}, ...cards));
    this.updateControls();
  }
}
