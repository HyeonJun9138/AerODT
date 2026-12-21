// AerODT interface tones, transitions and isolated aircraft events, synthesised.
// Produced 2026-12-09 with the sound files in ./sound (see sound_manifest.json); the design is in
// the sound plan of the same date. One timbre and the five notes of D major for every tone.
// The caller owns the AudioContext, scene policy, buses and listener position.
const hz = {
  B3: 246.94,
  D4: 293.665,
  A4: 440,
  B4: 493.883,
  D5: 587.33,
  E5: 659.255,
  Fs5: 739.989,
  A5: 880,
  B5: 987.767,
  D6: 1174.659,
  Fs6: 1479.978,
};
const tau = 2 * Math.PI;
const db = (value) => Math.pow(10, value / 20);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const table = {
  "ui.tick": [0.04, -30, "누름"],
  "ui.tab": [0.055, -30, "탭, 보기 전환"],
  "ui.on": [0.08, -30, "켬"],
  "ui.off": [0.08, -32, "끔"],
  "ui.open": [0.13, -32, "창 열림"],
  "ui.close": [0.1, -34, "창 닫힘"],
  "ui.pick": [0.14, -28, "지도 대상 선택"],
  "ui.place": [0.16, -26, "지점 놓기"],
  "ui.remove": [0.09, -30, "지점 지움"],
  "ui.step": [0.055, -30, "배속 단계"],
  "ui.deny": [0.17, -28, "지금 할 수 없는 동작"],
  "ui.shutter": [0.09, -28, "촬영"],
  "ntf.send": [0.09, -26, "요청"],
  "ntf.receive": [0.2, -24, "응답"],
  "ntf.info": [0.24, -24, "안내"],
  "ntf.caution": [0.4, -20, "주의"],
  "ntf.warning": [0.56, -16, "경고"],
  "ntf.error": [0.3, -24, "오류"],
  "ntf.done": [0.9, -22, "완료"],
  "ntf.ready": [0.7, -22, "준비 완료"],
  "ntf.start": [0.26, -24, "시작"],
  "ntf.end": [1.1, -24, "마침"],
  "trn.enter": [0.38, -28, "입장"],
  "trn.leave": [0.24, -31, "홈으로 나감"],
  "trn.fly": [0.24, -35, "카메라 이동"],
  "trn.seat": [0.18, -31, "좌석 전환"],
  "evt.drone_start": [0.32, -26, "소형 드론 시동"],
  "evt.rotor_up": [1.5, -23, "로터 가속"],
  "evt.liftoff": [0.12, -25, "바퀴 떠오름"],
  "evt.touchdown": [0.22, -19, "착지와 스트럿"],
  "evt.wheel": [0.08, -27, "추가 바퀴 접지"],
  "evt.tire": [0.16, -27, "타이어 마찰"],
  "evt.rotor_down": [3.0, -23, "로터 감속"],
  "evt.nacelle_lock": [0.04, -29, "나셀 잠금"],
  "evt.drone_impact": [0.4, -18, "드론 충돌"],
};
const steps = [1, 2, 4, 6, 8, 10];
const stepNotes = ["D5", "E5", "Fs5", "A5", "B5", "D6"];
const picks = { vertiport: ["D5", "A5"], aircraft: ["A5", "D6"], route: ["E5", "B5"] };
export const cueIds = Object.freeze(Object.keys(table));
export function cueInfo(id, options = {}) {
  if (!Object.hasOwn(table, id)) throw new RangeError("Unknown AerODT sound " + id);
  let [duration, peakDb, label] = table[id];
  if (id === "trn.enter" && options.variant === "long") {
    duration = 0.58;
  }
  if (id === "trn.fly") {
    const travel = clamp(Number.isFinite(options.duration) ? options.duration : 1.5, 0.6, 3);
    const distance = Number.isFinite(options.distanceM)
      ? options.distanceM
      : 500 + ((travel - 0.6) / 2.4) * 4500;
    duration = 0.18 + (travel - 0.6) / 15;
    peakDb = -37 + 4 * clamp((distance - 500) / 4500, 0, 1);
  }
  if (id === "trn.seat" && options.variant === "out") duration = 0.16;
  return { id, label, duration, peakDb };
}

function randomGenerator(seed) {
  let value = Math.trunc(seed) >>> 0 || 91;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 2147483648 - 1;
  };
}
function filterBand(rate) {
  let low = 0,
    high = 0;
  return (x, bottom, top) => {
    high += (1 - Math.exp((-tau * top) / rate)) * (x - high);
    low += (1 - Math.exp((-tau * bottom) / rate)) * (high - low);
    return high - low;
  };
}
function ramp(u) {
  return Math.sin(Math.PI * 0.5 * clamp(u, 0, 1)) ** 2;
}
function layer(out, rate, start, length, fn) {
  const first = Math.round(start * rate),
    n = Math.round(length * rate);
  for (let i = 0; i < n && first + i < out.length; i++) {
    out[first + i] += fn(i / rate, i / Math.max(1, n - 1));
  }
}
function note(out, r, rand, start, len, freq, amp = 1, opts = {}) {
  const filter = filterBand(r);
  const f = typeof freq === "number" ? freq : hz[freq];
  const decay = opts.tick ? 0.006 : Math.max(0.008, len / (opts.sustain ? 2.7 : 4.6));
  let pink = 0;
  layer(out, r, start, len, (t, u) => {
    const p = tau * f * t,
      head = ramp(t / 0.002);
    const e = Math.exp(-t / decay);
    const f0 = Math.sin(p) * e;
    const harmonics = opts.bare
      ? 0
      : Math.exp(-t / (0.7 * decay)) *
        ((opts.second ?? db(-14)) * Math.sin(p * 2 + 0.11) + db(-24) * Math.sin(p * 3 + 0.19));
    let felt = 0;
    if (t < 0.005 && !opts.bare) {
      pink = 0.7 * pink + 0.3 * rand();
      felt = filter(pink, 2200, 4500) * 0.6 * Math.exp(-t / 0.0018);
    }
    const end = ramp(((1 - u) * len) / 0.004);
    return amp * head * end * (f0 + harmonics + felt);
  });
}
function air(out, r, rand, start, len, bounds, env, level = 1) {
  const f = filterBand(r);
  let prev = 0;
  layer(out, r, start, len, (t, u) => {
    const [lo, hi] = bounds(u, t);
    prev = 0.52 * prev + 0.48 * rand();
    return level * f(prev, lo, hi) * env(u, t) * ramp(t / 0.006) * ramp((len - t) / 0.01);
  });
}
function reflected(out, r) {
  const dry = new Float32Array(out);
  const taps = [
    [0.022, 0.044],
    [0.034, -0.036],
    [0.053, 0.031],
    [0.077, 0.026],
    [0.111, -0.02],
    [0.149, 0.015],
    [0.193, -0.009],
    [0.249, 0.005],
    [0.31, -0.003],
    [0.345, 0.0017],
  ];
  for (const [delay, amp] of taps) {
    const d = Math.round(delay * r);
    for (let i = d; i < out.length; i++) out[i] += dry[i - d] * amp;
  }
}
function chirp(out, r, start, len, f0, f1, amp, decay) {
  let phase = 0;
  layer(out, r, start, len, (t, u) => {
    phase += (tau * f0 * Math.pow(f1 / f0, u)) / r;
    return amp * Math.sin(phase) * ramp(t / 0.002) * Math.exp(-t / decay) * ramp((len - t) / 0.008);
  });
}
function electricRotor(out, r, rand, up) {
  const phases = [0.22, 1.13, 2.85, 5.16],
    detune = [0.991, 0.997, 1.004, 1.011];
  const bladeFilter = filterBand(r),
    airFilter = filterBand(r);
  let motor = 0;
  const dur = out.length / r;
  layer(out, r, 0, dur, (t, u) => {
    const speed = up ? ramp((u - 0.11) / 0.89) : 1 - ramp(u / 0.84);
    let pulse = 0,
      tone = 0;
    for (let j = 0; j < phases.length; j++) {
      phases[j] += (tau * (20 + 96 * speed) * detune[j]) / r;
      tone += (Math.sin(phases[j]) + 0.19 * Math.sin(phases[j] * 2)) / 4;
      pulse += Math.sin(phases[j]) * 0.1;
    }
    motor += (tau * (420 + 680 * speed)) / r;
    const wake = bladeFilter(rand(), 70, 350 + speed * 2900);
    const wash = airFilter(rand(), 65, 2200);
    const airEnv = up ? ramp(t / 0.42) : Math.max(0, 1 - u) ** 0.73;
    const shape = up ? ramp((dur - t) / 0.07) : ramp(t / 0.04);
    return (
      shape *
      (0.67 * airEnv * wake * (1 + pulse) +
        0.1 * tone * speed +
        0.038 * wash * airEnv +
        0.009 * Math.sin(motor) * speed)
    );
  });
}
function aircraft(out, r, rand, id, duration) {
  const tone = (start, len, f, amp) => note(out, r, rand, start, len, f, amp, { bare: true });
  const burst = (t, len, lo, hi, level, life) =>
    air(
      out,
      r,
      rand,
      t,
      len,
      () => [lo, hi],
      (u, s) => Math.exp(-s / life),
      level,
    );
  switch (id) {
    case "evt.drone_start":
      [1650, 2080, 2620].forEach((f, i) => tone(i * 0.085, 0.1, f, 0.8));
      break;
    case "evt.rotor_up":
    case "evt.rotor_down":
      electricRotor(out, r, rand, id === "evt.rotor_up");
      break;
    case "evt.liftoff":
      chirp(out, r, 0, 0.12, 150, 95, 1, 0.03);
      burst(0.003, 0.07, 150, 680, 0.57, 0.015);
      break;
    case "evt.touchdown":
      chirp(out, r, 0, 0.22, 82, 38, 1, 0.062);
      chirp(out, r, 0.003, 0.11, 325, 209, 0.34, 0.03);
      burst(0, 0.14, 70, 900, 1.65, 0.028);
      chirp(out, r, 0.05, 0.09, 225, 130, 0.37, 0.022);
      burst(0.05, 0.09, 220, 750, 0.65, 0.019);
      break;
    case "evt.wheel":
      chirp(out, r, 0, 0.08, 190, 86, 1, 0.017);
      burst(0.002, 0.06, 120, 670, 1.2, 0.019);
      break;
    case "evt.tire":
      air(
        out,
        r,
        rand,
        0,
        0.16,
        () => [1650, 3050],
        (u) => Math.sin(Math.PI * u) ** 1.7,
      );
      break;
    case "evt.nacelle_lock":
      tone(0, 0.04, 700, 0.75);
      burst(0.001, 0.028, 450, 2400, 1, 0.005);
      break;
    case "evt.drone_impact":
      chirp(out, r, 0, 0.22, 105, 43, 0.8, 0.057);
      burst(0, 0.34, 80, 3500, 1.6, 0.055);
      [0.025, 0.064, 0.113, 0.182, 0.254].forEach((t, i) => {
        tone(t, 0.042, 720 - i * 65, 0.23 / (1 + i * 0.2));
        burst(t, 0.038, 670, 3300, 0.9 / (1 + i * 0.2), 0.008);
      });
      break;
  }
}
// Soft mallet with a rounded attack and a short, slightly detuned upper partial.
// Navigation has a fixed musical release, independent of loading and camera speed.
function chime(out, rate, start, length, key, level, attack = 0.009) {
  const omega = tau * hz[key];
  layer(out, rate, start, length, (t, u) => {
    const envelope = ramp(t / attack) * Math.exp(-4.8 * u) * ramp((1 - u) / 0.19);
    const p = omega * t;
    return level * envelope * (Math.sin(p) + 0.16 * Math.exp(-6 * u) * Math.sin(2.004 * p));
  });
}
function transitions(out, r, id, options, dur) {
  const strike = (t, key, level, attack) => chime(out, r, t, dur - t, key, level, attack);
  if (id === "trn.enter") {
    const extended = options.variant === "long";
    strike(0, "D4", 0.84);
    strike(extended ? 0.071 : 0.052, "A4", 0.68);
    strike(extended ? 0.132 : 0.094, "D5", 0.42);
    reflected(out, r);
  } else if (id === "trn.leave") {
    strike(0, "A4", 0.72);
    strike(0.05, "D4", 1);
  } else if (id === "trn.fly") {
    strike(0, "D4", 1, 0.027);
    strike(0.025, "A4", 0.36, 0.034);
  } else {
    const inside = options.variant !== "out";
    strike(0, inside ? "A4" : "D4", 0.82, 0.005);
    strike(0.028, inside ? "D4" : "A4", 0.7);
  }
}
export function renderCue(id, options = {}) {
  const info = cueInfo(id, options);
  const r = options.sampleRate ?? 48000;
  if (!Number.isFinite(r) || r < 16000 || r > 192000)
    throw new RangeError("Unsupported audio sample rate");
  const out = new Float32Array(Math.round(info.duration * r));
  const rand = randomGenerator(options.seed ?? 335791);
  const n = (t, len, f, amp = 1, opts = {}) => note(out, r, rand, t, len, f, amp, opts);
  const pair = (f, g, t, l1, l2) => {
    n(0, l1, f);
    n(t, l2, g);
  };
  const d = info.duration;
  if (id.startsWith("evt.")) aircraft(out, r, rand, id, d);
  else if (id.startsWith("trn.")) transitions(out, r, id, options, d);
  else {
    switch (id) {
      case "ui.tick":
        n(0, 0.024, "Fs5", 1, { tick: true });
        break;
      case "ui.tab":
        n(0, 0.032, "A5", 1, { tick: true });
        break;
      case "ui.on":
        pair("D5", "A5", 0.042, 0.035, 0.035);
        break;
      case "ui.off":
        pair("A5", "D5", 0.042, 0.035, 0.035);
        break;
      case "ui.open":
        pair("D5", "Fs5", 0.048, 0.07, 0.08);
        air(
          out,
          r,
          rand,
          0.015,
          0.08,
          () => [400, 2600],
          (u) => Math.sin(Math.PI * u),
          0.11,
        );
        break;
      case "ui.close":
        pair("Fs5", "D5", 0.04, 0.048, 0.06);
        break;
      case "ui.pick":
        for (const f of picks[options.variant] ?? picks.vertiport) n(0, 0.14, f, 0.69);
        break;
      case "ui.place":
        n(0, 0.032, "D4", 0.9, { tick: true });
        n(0.02, 0.11, "B5", 0.73);
        break;
      case "ui.remove":
        pair("B4", "A4", 0.038, 0.045, 0.052);
        break;
      case "ui.step":
        n(0, 0.055, stepNotes[Math.max(0, steps.indexOf(options.step ?? 1))]);
        break;
      case "ui.deny":
        n(0, 0.04, "B3", 1, { bare: true });
        n(0.13, 0.04, "B3", 0.9, { bare: true });
        break;
      case "ui.shutter":
        air(
          out,
          r,
          rand,
          0,
          0.012,
          () => [2200, 4400],
          (u) => Math.exp(-4 * u),
        );
        air(
          out,
          r,
          rand,
          0.028,
          0.03,
          () => [700, 1800],
          (u) => Math.exp(-4 * u),
          0.7,
        );
        break;
      case "ntf.send":
        pair("A4", "E5", 0.038, 0.048, 0.052);
        break;
      case "ntf.receive":
        pair("A5", "D6", 0.075, 0.095, 0.125);
        break;
      case "ntf.info":
        pair("E5", "A5", 0.095, 0.11, 0.145);
        break;
      case "ntf.caution":
        n(0, 0.11, "A5", 1, { second: db(-8) });
        n(0.19, 0.11, "A5", 0.96, { second: db(-8) });
        break;
      case "ntf.warning":
        n(0, 0.41, "D5", 0.14, { sustain: true });
        for (const t of [0, 0.15, 0.3]) n(t, 0.09, "B5", 1, { sustain: true });
        break;
      case "ntf.error":
        pair("D4", "B3", 0.105, 0.14, 0.195);
        break;
      case "ntf.done":
        n(0, 0.16, "A5", 0.82);
        n(0.11, 0.18, "D6", 0.87);
        n(0.22, 0.52, "Fs6", 1, { sustain: true });
        reflected(out, r);
        break;
      case "ntf.ready":
        air(
          out,
          r,
          rand,
          0,
          0.3,
          (u) => [240, 600 + 2300 * u],
          (u) => ramp(u),
          0.68,
        );
        for (const f of ["D5", "A5"]) n(0.3, 0.4, f, 0.65, { sustain: true });
        reflected(out, r);
        break;
      case "ntf.start":
        n(0, 0.12, "D5", 0.76);
        n(0.083, 0.177, "A5", 1, { sustain: true });
        for (let i = Math.round(0.083 * r); i < out.length; i++)
          out[i] *= 0.72 + 0.28 * ramp((i / r - 0.083) / 0.032);
        break;
      case "ntf.end":
        n(0, 0.2, "Fs6", 0.8);
        n(0.14, 0.21, "D6", 0.84);
        n(0.28, 0.6, "A5", 1, { sustain: true });
        reflected(out, r);
        break;
    }
    const timbre = filterBand(r);
    for (let i = 0; i < out.length; i++) out[i] = timbre(out[i], 200, 7000);
  }
  let max = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] *= ramp(i / (r * 0.0015)) * ramp((out.length - 1 - i) / (r * 0.004));
    max = Math.max(max, Math.abs(out[i]));
  }
  const scale = max > 0 ? db(info.peakDb) / max : 0;
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}
// Pass a context created by the host's user gesture, and its chosen mixer bus.
// Return the source so the host can stop it while hiding or disposing a scene.
export function playCue(context, destination, id, options = {}) {
  if (id === "trn.fly" && Number.isFinite(options.distanceM) && options.distanceM < 500)
    return null;
  const data = renderCue(id, { ...options, sampleRate: context.sampleRate });
  const buffer = context.createBuffer(1, data.length, context.sampleRate);
  buffer.copyToChannel(data, 0);
  const src = context.createBufferSource(),
    gain = context.createGain();
  src.buffer = buffer;
  src.playbackRate.value = Math.pow(2, clamp(options.pitchSemitones ?? 0, -0.15, 0.15) / 12);
  gain.gain.value = db(clamp(options.gainDb ?? 0, -80, 6));
  const spatial = id === "ui.pick" || id.startsWith("evt.");
  const pan =
    spatial && typeof context.createStereoPanner === "function"
      ? context.createStereoPanner()
      : null;
  if (pan) {
    const limit = id === "ui.pick" ? 0.3 : 1;
    pan.pan.value = clamp(options.pan ?? 0, -limit, limit);
    // Match the centered reference WAV on each speaker through an equal-power panner.
    gain.gain.value *= Math.SQRT2;
  }
  src.connect(gain);
  if (pan) {
    gain.connect(pan);
    pan.connect(destination);
  } else gain.connect(destination);
  src.addEventListener(
    "ended",
    () => {
      src.disconnect();
      gain.disconnect();
      if (pan) pan.disconnect();
    },
    { once: true },
  );
  src.start(options.when ?? context.currentTime);
  return src;
}
