// Channels are taken from the published VDT snapshot. Derived quantities are named separately.
export function vdtSolver(drive, binding) {
  const engine = {python:'JSBSim / Python', kfds:'JSBSim / KFDS', vdt_dynamic:'VDT Dynamic'}[drive];
  const step = Number.isFinite(binding?.step_s) ? (binding.step_s * 1000) + ' ms' : '';
  return [engine ?? drive, binding?.model, step].filter(Boolean).join(' / ');
}

const channels = new Map();
const groups = [];
const register = (id, ko, en, unit, group, options = {}) => {
  const path = id.split('.');
  channels.set(id, {id, ko, en, unit, group, read: state => path.reduce((node, key) => node?.[key], state), ...options});
  return id;
};
const section = (id, ko, en) => {
  groups.push({id, ko, en});
  return ([path, label, labelEn, unit, options]) => register(path, label, labelEn, unit, id, options);
};
const createCharts = (channel, definitions) => definitions.map(([id, ko, en, series]) => {
  const lines = series.map(([signal, reference]) => {
    const actual = channel(signal);
    return {id: actual, reference: reference && channel(reference)};
  });
  return {id, ko, en, group: channels.get(lines[0].id).group, lines};
});

const flight = section('flight', '비행 상태', 'Flight state');
const control = section('control', '틸트와 제어', 'Tilt & control');
const aero = section('aero', '공력과 하중', 'Aerodynamics & loads');
const drive = section('drive', '로터와 전력', 'Rotors & power');
const wind = section('wind', '바람과 센서', 'Wind & sensors');

const reference = (id, ko, en, unit) => [`vdt.control.${id}`, ko, en, unit];
const angular = {wrap: 360};
const numeric = array => array.every(Number.isFinite);
const horizon = state => {
  if (!numeric([state.roll_deg, state.pitch_deg])) return null;
  const pitch = state.pitch_deg * Math.PI / 180;
  const roll = state.roll_deg * Math.PI / 180;
  return [Math.sin(pitch), -Math.cos(pitch) * Math.sin(roll), -Math.cos(pitch) * Math.cos(roll)];
};
const aeroUp = state => {
  const force = state.vdt?.aero?.force_body_n;
  const up = horizon(state);
  if (!up || force?.length !== 3 || !numeric(force)) return null;
  return up.reduce((sum, direction, i) => sum + direction * force[i], 0);
};
const rotorUp = state => {
  const up = horizon(state);
  const thrust = state.vdt?.drives?.map(motor => motor.thrust_n);
  const [left, right] = state.vdt?.tilt_from_vertical_deg ?? [];
  if (!up || thrust?.length !== 4 || !numeric([...thrust, left, right])) return null;
  // The snapshot lists left/right hinges and drives in M1 front right, M2 rear left,
  // M3 front left, M4 rear right order. Body thrust is [sin(tilt), 0, -cos(tilt)].
  return [right, 0, left, 0].reduce((sum, angle, i) => {
    const radians = angle * Math.PI / 180;
    return sum + thrust[i] * (up[0] * Math.sin(radians) - up[2] * Math.cos(radians));
  }, 0);
};

const charts = [
  ...createCharts(flight, [
    ['altitude', '고도', 'Altitude', [[['altitude_m', '기준 지면 위 고도', 'Height above simulation datum', 'm'],
      reference('transition.height_goal_m', '전환 목표 고도', 'Transition altitude target', 'm')]]],
    ['speed', '대기속도와 지상속도', 'Air and ground speed', [
      [['airspeed_mps', '진대기속도', 'True airspeed', 'm/s']],
      [['derived.groundspeed_mps', '수평 지상속도', 'Horizontal ground speed', 'm/s', {
        read: s => numeric([s.north_mps, s.east_mps]) ? Math.hypot(s.north_mps, s.east_mps) : null,
      }]],
    ]],
    ['vertical_speed', '상승·하강률', 'Vertical speed', [
      [['climb_mps', '수직속도', 'Vertical speed', 'm/s'], reference('climb_ref_mps', '수직속도 지령', 'Vertical speed target', 'm/s')],
    ]],
    ['attitude', '기체 자세', 'Aircraft attitude', [
      [['roll_deg', '롤', 'Roll', '°'], reference('roll_ref_deg', '롤 지령', 'Roll target', '°')],
      [['pitch_deg', '피치', 'Pitch', '°'], reference('pitch_ref_deg', '피치 지령', 'Pitch target', '°')],
    ]],
    ['heading', '방위', 'Heading', [
      [['heading_deg', '방위', 'Heading', '°', angular], [...reference('heading_ref_deg', '방위 지령', 'Heading target', '°'), angular]],
    ]],
    ['rates', '롤·피치·요 각속도', 'Roll, pitch & yaw rates', [
      [['vdt.rates_deg_s.0', '롤 각속도 p', 'Roll rate p', '°/s']],
      [['vdt.rates_deg_s.1', '피치 각속도 q', 'Pitch rate q', '°/s']],
      [['vdt.rates_deg_s.2', '요 각속도 r', 'Yaw rate r', '°/s']],
    ]],
    ['position', '출발점 기준 위치', 'Position from departure', [
      [['north_m', '북쪽 위치', 'North position', 'm']], [['east_m', '동쪽 위치', 'East position', 'm']],
    ]],
  ]),
  ...createCharts(control, [
    ['tilt', '전방 나셀 틸트', 'Front nacelle tilt', [
      [['vdt.tilt_from_vertical_deg.0', '왼쪽 나셀', 'Left nacelle', '°'],
        ['vdt.tilt_target_from_vertical_deg.0', '왼쪽 목표', 'Left target', '°']],
      [['vdt.tilt_from_vertical_deg.1', '오른쪽 나셀', 'Right nacelle', '°'],
        ['vdt.tilt_target_from_vertical_deg.1', '오른쪽 목표', 'Right target', '°']],
      [reference('tilt_ref_deg', '공통 틸트 지령', 'Collective tilt target', '°')],
      [reference('manual_tilt_deg', '수동 틸트 요청', 'Manual tilt request', '°')],
    ]],
    ['tilt_rate', '나셀 회전 속도', 'Nacelle rates', [
      [['vdt.tilt_rate_deg_s.0', '왼쪽 힌지', 'Left hinge', '°/s']],
      [['vdt.tilt_rate_deg_s.1', '오른쪽 힌지', 'Right hinge', '°/s']],
    ]],
    ['surfaces', '조종면 각도', 'Control surface angles', [
      [['vdt.surface_deg.0', '에일러론', 'Aileron', '°'], ['vdt.surface_cmd_deg.0', '에일러론 지령', 'Aileron target', '°']],
      [['vdt.surface_deg.1', '왼쪽 러더베이터', 'Left ruddervator', '°'], ['vdt.surface_cmd_deg.1', '왼쪽 러더베이터 지령', 'Left ruddervator target', '°']],
      [['vdt.surface_deg.2', '오른쪽 러더베이터', 'Right ruddervator', '°'], ['vdt.surface_cmd_deg.2', '오른쪽 러더베이터 지령', 'Right ruddervator target', '°']],
    ]],
    ['control_torque', '자세 모멘트 지령', 'Attitude moment demand', [
      ...['롤|Roll', '피치|Pitch', '요|Yaw'].map((axes, i) => {
        const [ko, en] = axes.split('|');
        return [[`vdt.control.torque_ref_nm.${i}`, ko, en, 'N·m']];
      }),
    ]],
    ['control_yaw', '로터 요 제어', 'Rotor yaw control', [[
      ['vdt.control.rotor_yaw_share', '로터 요 배분 비율', 'Rotor yaw allocation share', ''],
    ]]],
    ['allocation', '힘 배분 잔차', 'Allocation residual', [[
      ['vdt.control.residual', '힘·모멘트 배분 잔차', 'Force/moment allocation residual', ''],
    ]]],
  ]),
  ...createCharts(aero, [
    ['lift', '양력과 항력', 'Lift & drag', [
      [['vdt.aero.lift_n', '공력 양력', 'Aerodynamic lift', 'N']],
      [['vdt.aero.drag_n', '항력', 'Drag', 'N']],
    ]],
    ['vertical_load', '양력과 수직력', 'Lift & vertical forces', [
      [['vdt.aero.lift_n', '공력 양력', 'Aerodynamic lift', 'N']],
      [['derived.aero_vertical_n', '공력 수직성분', 'Aerodynamic force upward', 'N', {read: aeroUp}]],
      [['derived.rotor_vertical_n', '로터 수직성분 (추정)', 'Rotor force upward (estimated)', 'N', {read: rotorUp}]],
    ]],
    ['incidence', '받음각과 옆미끄럼각', 'Angle of attack & sideslip', [
      [['vdt.aero.alpha_deg', '받음각', 'Angle of attack', '°', angular]],
      [['vdt.aero.beta_deg', '옆미끄럼각', 'Sideslip', '°'], reference('sideslip_ref_deg', '옆미끄럼각 지령', 'Sideslip target', '°')],
    ]],
    ['dynamic_pressure', '동압', 'Dynamic pressure', [[['vdt.aero.qbar_pa', '동압', 'Dynamic pressure', 'Pa']]]],
    ['aero_force', '기체축 공력', 'Body-axis aerodynamic force', [
      ...['X', 'Y', 'Z'].map((axis, i) => [[`vdt.aero.force_body_n.${i}`, axis, axis, 'N']]),
    ]],
    ['aero_moment', '기체축 공력 모멘트', 'Body-axis aerodynamic moment', [
      ...['X', 'Y', 'Z'].map((axis, i) => [[`vdt.aero.moment_body_nm.${i}`, axis, axis, 'N·m']]),
    ]],
  ]),
];

export const DRIVE_SIGNALS = {
  rpm: ['프로펠러 회전수', 'Propeller speed', 'rpm'], motor_rpm: ['모터 회전수', 'Motor speed', 'rpm'],
  target_rpm: ['회전수 지령', 'Speed setpoint', 'rpm'], thrust_n: ['추력', 'Thrust', 'N'],
  target_thrust_n: ['추력 지령', 'Thrust setpoint', 'N'], duty: ['듀티비', 'Duty cycle', ''],
  voltage_v: ['단자 전압', 'Terminal voltage', 'V'], current_a: ['모터 전류', 'Motor current', 'A'],
  back_emf_v: ['역기전력', 'Back EMF', 'V'], torque_nm: ['축 토크', 'Shaft torque', 'N·m'],
  electrical_w: ['전기 입력', 'Electrical input', 'W'], shaft_w: ['기계 출력', 'Shaft output', 'W'],
  bus_current_a: ['버스 전류', 'Bus current', 'A'], pwm_us: ['펄스 폭', 'Pulse width', 'μs'],
  inverter_drop_v: ['인버터 전압강하', 'Inverter drop', 'V'], inverter_current_a: ['인버터 전류', 'Inverter current', 'A'],
  advance_ratio: ['전진비', 'Advance ratio', ''], blade_deg: ['블레이드 피치', 'Blade pitch', '°'],
  axial_inflow_mps: ['축방향 유입속도', 'Axial inflow', 'm/s'],
  tip_mach: ['팁 마하수', 'Tip Mach', 'Ma'], ct: ['추력계수', 'Thrust coefficient', ''],
  induced_mps: ['유도속도', 'Induced velocity', 'm/s'], prop_torque_nm: ['프로펠러 토크', 'Propeller torque', 'N·m'],
  prop_load_w: ['프로펠러 부하', 'Propeller load', 'W'], limited: ['출력 제한', 'Limited', '0/1'],
};
export const PACK_SIGNALS = {
  soc_pct: ['배터리 잔량', 'State of charge', '%'], voltage_v: ['배터리 전압', 'Battery voltage', 'V'],
  current_a: ['배터리 전류', 'Battery current', 'A'], power_w: ['배터리 출력', 'Battery power', 'W'],
  energy_wh: ['사용 에너지', 'Energy used', 'Wh'], cell_v: ['셀 전압', 'Cell voltage', 'V'],
  cell_ocv_v: ['셀 개방전압', 'Cell OCV', 'V'], cell_current_a: ['셀 전류', 'Cell current', 'A'],
  module_v: ['모듈 전압', 'Module voltage', 'V'], pack_v: ['팩 전압', 'Pack voltage', 'V'],
  loss_w: ['손실', 'Loss', 'W'], electrochemical_w: ['전기화학 출력', 'Electrochemical power', 'W'],
  efficiency: ['효율', 'Efficiency', ''], capacity_ah: ['용량', 'Capacity', 'Ah'],
  cell_temperature_c: ['셀 온도', 'Cell temperature', '°C'], enabled: ['공급 가능', 'Supply enabled', '0/1'],
};

const motorSignal = (i, key) => {
  const [ko, en, unit] = DRIVE_SIGNALS[key];
  return [`vdt.drives.${i}.${key}`, `M${i + 1} ${ko}`, `M${i + 1} ${en}`, unit];
};
const pack = key => [`vdt.battery.${key}`, ...PACK_SIGNALS[key]];
charts.push(...createCharts(drive, [
  ...[
    ['rpm', '로터 회전수', 'Rotor speed', 'target_rpm'],
    ['thrust_n', '로터별 추력', 'Thrust by rotor', 'target_thrust_n'],
    ['axial_inflow_mps', '로터별 축방향 유입속도', 'Axial inflow by rotor'],
    ['current_a', '모터 전류', 'Motor current'], ['blade_deg', '블레이드 피치', 'Blade pitch'],
  ].map(([key, ko, en, target]) => [key, ko, en, Array.from({length: 4}, (_, i) =>
    [motorSignal(i, key), target && motorSignal(i, target)])]),
  ...['power_w', 'soc_pct', 'voltage_v', 'current_a', 'energy_wh'].map(key => {
    const [ko, en] = PACK_SIGNALS[key];
    return [`battery_${key}`, ko, en, [[pack(key)]]];
  }),
]));
for (let i = 0; i < 4; i++) for (const key of Object.keys(DRIVE_SIGNALS)) drive(motorSignal(i, key));
for (const key of Object.keys(PACK_SIGNALS)) drive(pack(key));

const vector = (path, ko, en, unit, axes) => axes.map(([axis, axisEn], i) =>
  [[`${path}.${i}`, `${ko} ${axis}`, `${en} ${axisEn}`, unit]]);
const XYZ = ['X', 'Y', 'Z'].map(axis => [axis, axis]);
const NED = [['북', 'N'], ['동', 'E'], ['하', 'D']];
charts.push(...createCharts(wind, [
  ['wind_speed', '풍속', 'Wind speed', [
    [['vdt.wind.speed_mps', '수평 풍속', 'Horizontal wind speed', 'm/s']],
    [['vdt.wind.up_mps', '상향 풍속', 'Upward wind speed', 'm/s']],
  ]],
  ['wind_components', '풍속 성분', 'Wind components', vector('vdt.wind.ned_mps', '풍속', 'Wind', 'm/s', NED)],
  ['wind_heading', '바람이 불어오는 방위', 'Wind from', [[['vdt.wind.from_deg', '풍향', 'Wind direction', '°', angular]]]],
  ['imu_accel', 'IMU 비력', 'IMU specific force', vector('sensors.imu.specific_force_mps2', '비력', 'Specific force', 'm/s²', XYZ)],
  ['imu_gyro', 'IMU 각속도', 'IMU angular velocity', vector('sensors.imu.angular_velocity_radps', '각속도', 'Angular velocity', 'rad/s', XYZ)],
  ['gps_speed', 'GPS 속도', 'GPS velocity', vector('sensors.gps.velocity_ned_mps', 'GPS 속도', 'GPS velocity', 'm/s', NED)],
  ['gps_alt', 'GPS 고도', 'GPS altitude', [[['sensors.gps.altitude_m', 'GPS 고도', 'GPS altitude', 'm']]]],
  ['barometer', '기압 센서', 'Barometer', [[['sensors.barometer.pressure_pa', '정압', 'Static pressure', 'Pa']]]],
  ['mag', '자기장 센서', 'Magnetometer', vector('sensors.magnetometer.field_body_ut', '자기장', 'Magnetic field', 'μT', XYZ)],
]));

[
  ['north_mps', '북쪽 속도', 'North velocity', 'm/s'], ['east_mps', '동쪽 속도', 'East velocity', 'm/s'],
  ['distance_m', '이동거리', 'Distance', 'm'], ['gimbal_deg', '카메라 짐벌 피치', 'Camera gimbal pitch', '°'],
  ['grounded', '접지 상태', 'On ground', '0/1'],
  ['mission.metrics.landing_pad_error_m', '착륙 위치 오차', 'Landing pad error', 'm'],
  ['mission.metrics.parked_pad_error_m', '정차 위치 오차', 'Parked pad error', 'm'],
  ['mission.metrics.wing_load_fraction', '순항 날개 하중 비율', 'Cruise wing load fraction', ''],
].forEach(flight);
[
  reference('speed_ref_mps', '전진 대기속도 지령', 'Forward airspeed target', 'm/s'),
  reference('solved', '힘 배분 계산 성공', 'Allocation solved', '0/1'),
  ...[0, 1, 2, 3].flatMap(i => [
    [`vdt.control.thrust_limit_n.${i}`, `M${i + 1} 가용 추력`, `M${i + 1} available thrust`, 'N'],
    [`vdt.control.rotor_fraction.${i}`, `M${i + 1} 추력 배분`, `M${i + 1} thrust fraction`, ''],
    [`vdt.gear_wow.${i}`, `착륙장치 ${i + 1} 접지`, `Gear ${i + 1} on ground`, '0/1'],
    [`vdt.gear_compression_m.${i}`, `착륙장치 ${i + 1} 압축`, `Gear ${i + 1} compression`, 'm'],
    [`vdt.gear_load.${i}`, `착륙장치 ${i + 1} 하중비`, `Gear ${i + 1} load ratio`, ''],
  ]),
].forEach(control);
[
  ['vdt.aero.rho_kg_m3', '공기 밀도', 'Air density', 'kg/m³'],
  ['vdt.reference_shift_chords', '피치 모멘트 기준 이동', 'Pitch moment reference shift', 'chord'],
].forEach(aero);
[
  ['sensors.gps.latitude_deg', 'GPS 위도', 'GPS latitude', '°'],
  ['sensors.gps.longitude_deg', 'GPS 경도', 'GPS longitude', '°', angular],
  ['sensors.gps.has_3d_fix', 'GPS 위치 측정', 'GPS 3D fix', '0/1'],
  ['sensors.barometer.altitude_m', '기압고도', 'Pressure altitude', 'm'],
  ['sensors.barometer.temperature_c', '기온', 'Temperature', '°C'],
  ['sensors.magnetometer.heading_deg', '나침반 방위', 'Magnetic heading', '°', angular],
].forEach(wind);
groups.push({id: 'raw', ko: '동역학 원시 신호', en: 'Raw dynamics signals'});

export const TRACE_GROUPS = Object.freeze(groups);
export const TRACE_CHARTS = Object.freeze(charts);
export const TRACE_LAYOUTS = [
  {id: 'flight', ko: '기본 비행', en: 'Flight', charts: ['altitude', 'speed', 'vertical_speed', 'attitude', 'heading', 'rates']},
  {id: 'tilt', ko: '로터 각도', en: 'Tilt', charts: ['tilt', 'tilt_rate', 'axial_inflow_mps', 'vertical_load', 'attitude', 'speed']},
  {id: 'power', ko: '추진', en: 'Propulsion', charts: ['rpm', 'thrust_n', 'battery_power_w', 'battery_soc_pct', 'current_a', 'blade_deg']},
  {id: 'aero', ko: '공력', en: 'Aerodynamics', charts: ['lift', 'incidence', 'dynamic_pressure', 'surfaces', 'aero_moment', 'wind_speed']},
];

export const TRACE_CAPACITY = 60000;
const BLOCK_SIZE = 512;
const contexts = [
  ['phase', s => s.phase], ['flight_regime', s => s.flight_regime], ['mission.test_phase', s => s.mission?.test_phase],
  ['mode', s => s.mode], ['vdt.control.tilt_limit', s => s.vdt?.control?.tilt_limit],
  ['vdt.control.preset', s => s.vdt?.control?.preset], ['cruise_requested', s => s.cruise_requested],
  ...['forward', 'reverse', 'active', 'direction', 'stage'].map(key =>
    [`vdt.control.transition.${key}`, s => s.vdt?.control?.transition?.[key]]),
];
export const TRACE_CONTEXT = Object.freeze(Object.fromEntries(contexts.map(([key], index) => [key, index])));

export function transitionRegime(context) {
  const direction = context[TRACE_CONTEXT['vdt.control.transition.direction']];
  if (direction === 'forward') return 'transition_to_cruise';
  if (direction === 'reverse') return 'transition_to_hover';
  return context[TRACE_CONTEXT.flight_regime];
}

export class VdtTelemetry {
  constructor(capacity = TRACE_CAPACITY) {
    this.capacity = capacity;
    this.reset();
  }

  reset(meta = {}) {
    this.meta = meta;
    this.first = this.end = 0;
    this.blocks = new Map();
    this.signals = new Map(channels);
    this.revision = (this.revision ?? 0) + 1;
  }

  watch(path) {
    const id = `raw:${path}`;
    if (!this.signals.has(id)) this.signals.set(id, {
      id, ko: path, en: path, unit: '', group: 'raw', read: s => s.vdt?.raw?.[path],
    });
    return id;
  }

  capture(state) {
    const time = state.time_s;
    if (!state.vdt || !Number.isFinite(time) || time < this.lastTime) return false;
    const replace = time === this.lastTime;
    const index = replace ? this.end - 1 : this.end++;
    const blockId = Math.floor(index / BLOCK_SIZE);
    let block = this.blocks.get(blockId);
    if (!block) {
      block = {times: new Float64Array(BLOCK_SIZE), data: new Map(), contexts: []};
      this.blocks.set(blockId, block);
    }
    const slot = index % BLOCK_SIZE;
    block.times[slot] = time;
    const values = contexts.map(([, read]) => read(state) ?? null);
    const previous = index > this.first && this.contextAt(index - 1);
    block.contexts[slot] = previous && values.every((value, i) => value === previous[i]) ? previous : values;
    for (const [id, signal] of this.signals) {
      const value = signal.read(state);
      const number = typeof value === 'boolean' ? Number(value) : Number.isFinite(value) ? value : NaN;
      let data = block.data.get(id);
      if (!data && Number.isFinite(number)) {
        data = new Float64Array(BLOCK_SIZE).fill(NaN);
        block.data.set(id, data);
      }
      if (data) data[slot] = number;
    }
    while (this.length > this.capacity) {
      if (++this.first % BLOCK_SIZE === 0) this.blocks.delete(this.first / BLOCK_SIZE - 1);
    }
    this.revision++;
    return true;
  }

  get length() { return this.end - this.first; }
  get firstTime() { return this.timeAt(this.first); }
  get lastTime() { return this.timeAt(this.end - 1); }
  block(index) { return this.blocks.get(Math.floor(index / BLOCK_SIZE)); }
  timeAt(index) { return index >= this.first && index < this.end ? this.block(index)?.times[index % BLOCK_SIZE] : undefined; }
  contextAt(index) { return this.block(index)?.contexts[index % BLOCK_SIZE]; }
  valueAt(index, id) { return this.block(index)?.data.get(id)?.[index % BLOCK_SIZE]; }

  // For each plot, resolve a signal once per retained block. A missing column still marks a gap.
  *signalBlocks(id, from, end) {
    while (from < end) {
      const block = this.block(from), first = from % BLOCK_SIZE;
      const length = Math.min(BLOCK_SIZE - first, end - from);
      yield {times: block.times, values: block.data.get(id), first, limit: first + length};
      from += length;
    }
  }

  lowerBound(time, inclusive = true) {
    let lo = this.first, hi = this.end;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const sample = this.timeAt(mid);
      if (sample < time || (!inclusive && sample === time)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  nearest(time) {
    if (!this.length) return null;
    const right = Math.min(this.end - 1, this.lowerBound(time));
    return right > this.first && time - this.timeAt(right - 1) <= this.timeAt(right) - time ? right - 1 : right;
  }

  extent() {
    return this.length ? [this.firstTime, Math.max(this.firstTime + 1, this.lastTime)] : [0, 1];
  }

  // A single shared set of bands is used by every visible chart.
  transitions(start, end) {
    const bands = [];
    let active = null;
    for (let i = Math.max(this.first, this.lowerBound(start) - 1); i < this.end; i++) {
      const time = this.timeAt(i);
      if (time > end) break;
      const regime = transitionRegime(this.contextAt(i));
      if (active && regime !== active.regime) {
        active.end = time;
        active = null;
      }
      if (!active && (regime === 'transition_to_cruise' || regime === 'transition_to_hover')) {
        active = {start: Math.max(start, time), end: Math.min(end, this.lastTime), regime};
        bands.push(active);
      }
    }
    return bands;
  }
}

function csvCell(value) {
  if (value == null) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Export the published samples at their original timestamps. Plot reduction never feeds this function.
export function telemetryExport(history, {format = 'csv', range, ids = history.signals.keys()} = {}) {
  const signals = Array.from(new Set(ids), id => history.signals.get(id)).filter(Boolean);
  const columns = [{id: 'time_s', unit: 's'}, ...contexts.map(([id]) => ({id})),
    ...signals.map(({id, unit}) => ({id, unit}))];
  const first = range ? history.lowerBound(range[0]) : history.first;
  const end = range ? history.lowerBound(range[1], false) : history.end;
  const json = format === 'json';
  const parts = json ? [JSON.stringify({schema_version: 1, ...history.meta, source: 'published_vdt_snapshots',
    retained_from_s: history.firstTime, retained_to_s: history.lastTime, columns}).slice(0, -1), ',"samples":[\n'] :
    ['\ufeff' + columns.map(column => csvCell(column.id)).join(',') + '\r\n'];
  let lines = [];
  for (let i = first; i < end; i++) {
    const row = [history.timeAt(i), ...history.contextAt(i)];
    for (const {id} of signals) {
      const value = history.valueAt(i, id);
      row.push(Number.isFinite(value) ? value : null);
    }
    lines.push(json ? (i === first ? '' : ',\n') + JSON.stringify(row) : row.map(csvCell).join(',') + '\r\n');
    if (lines.length === BLOCK_SIZE) {
      parts.push(lines.join(''));
      lines = [];
    }
  }
  parts.push(lines.join(''));
  if (json) parts.push('\n]}\n');
  return parts;
}
