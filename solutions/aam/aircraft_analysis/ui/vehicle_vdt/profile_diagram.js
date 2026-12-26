// The pictures of the flight simulation: the two mode cards' sketches, and the mission profile a flight test is
// set up on (height against the way flown, from the Jamsil deck to the selected arrival deck). The profile is drawn from
// the plan itself, so what is chosen under it is what the line shows.
const SVG = 'http://www.w3.org/2000/svg';
const LEFT = 70, RIGHT = 930;

function svg(document, tag, attributes = {}, text) {
  const node = document.createElementNS ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text != null) node.textContent = text;
  return node;
}

// What the nacelles do through a conversion, as points of the height line between two x positions.
function shapePoints(shape, change, x0, x1, base) {
  const points = [];
  for (let step = 0; step <= 24; step++) {
    const progress = step / 24, eased = progress * progress * (3 - 2 * progress);
    const height = shape === 'climb' ? base + change * eased : shape === 'descend' ? base - change * eased
      : shape === 'bump' ? base + change * Math.sin(Math.PI * progress) : shape === 'dip' ? base - change * Math.sin(Math.PI * progress) : base;
    points.push([x0 + (x1 - x0) * progress, height]);
  }
  return points;
}

// The server sends the three height landmarks of each procedure in rotor-to-wing order.
export function procedureLevels(plan, presets, inbound = false) {
  const departure = plan.departure_procedure ?? 'custom';
  const id = inbound && plan.arrival_procedure && plan.arrival_procedure !== 'mirror' ? plan.arrival_procedure : departure;
  const preset = presets?.find(item => item.id === id);
  if (!preset?.levels) return null;
  const cruise = plan.cruise_altitude_m, change = plan.height_change_m;
  const low = inbound ? plan.arrival_altitude_m : plan.transition_altitude_m;
  const values = {low, cruise, above: cruise + change, below: cruise - change, rotor: cruise - Math.min(change, (cruise - low) / 2)};
  const [hover, rotorEnd, wingEntry] = preset.levels.map(key => values[key]);
  return {id, hover, rotorEnd, wingEntry};
}

export function profileGeometry(plan, presets) {
  const out = procedureLevels(plan, presets), back = procedureLevels(plan, presets, true);
  const start = out?.hover ?? plan.transition_altitude_m, cruise = plan.cruise_altitude_m, arrive = plan.arrival_altitude_m;
  const x = {pad: LEFT, hover: LEFT + 34, convertStart: LEFT + (out?.id === 'T4' ? 140 : 44),
    convertEnd: LEFT + 244, cruiseStart: LEFT + 340, cruiseEnd: RIGHT - 302,
    approachEnd: RIGHT - 216, returnEnd: RIGHT - (back?.id === 'T4' ? 145 : 60), goal: RIGHT};
  const tilt = (a, b, from, to) => shapePoints(b >= a ? 'climb' : 'descend', Math.abs(b - a), from, to, a);
  const conversion = out ? tilt(out.rotorEnd, out.wingEntry, x.convertStart, x.convertEnd)
    : shapePoints(plan.height_shape, plan.height_change_m, x.convertStart, x.convertEnd, start);
  const afterConversion = conversion.at(-1)[1];
  const reverse = tilt(back?.wingEntry ?? arrive, back?.rotorEnd ?? arrive, x.approachEnd, x.returnEnd);
  const points = [[x.pad, 0], [x.pad, start], [x.hover + 10, start], ...conversion,
    [x.cruiseStart, cruise], [x.cruiseEnd, cruise], ...reverse, [x.goal, back?.hover ?? arrive], [x.goal, arrive], [x.goal, 0]];
  return {x, points, out, back, start, afterConversion, conversion, reverse,
    spans: [{id: 'takeoff', from: x.pad - 26, to: x.convertStart}, {id: 'conversion', from: x.convertStart, to: x.convertEnd},
      {id: 'cruise', from: x.convertEnd, to: x.approachEnd}, {id: 'return', from: x.approachEnd, to: x.returnEnd},
      {id: 'arrival', from: x.returnEnd, to: x.goal + 26}]};
}

function aircraft(document, x, y, tilt, className = 'fs-prof__craft') {
  // A side view small enough to read as a mark: body and tail, and a nacelle that stands up or lies forward
  // (0 degrees on the rotors, 90 on the wing). The nose is to the right, the way the flight goes.
  const g = svg(document, 'g', {class: className, transform: `translate(${x} ${y})`});
  g.append(svg(document, 'path', {d: 'M-14 -1 Q-14 -3.6 -6 -3.6 H7 Q14 -3.4 15 0 Q14 2.6 7 2.6 H-8 Q-14 2.4 -14 -1Z'}),
    svg(document, 'path', {d: 'M-13 -2.6 L-18 -9 H-14.4 L-8 -3.2Z'}),
    svg(document, 'rect', {x: -2.6, y: -12, width: 5.2, height: 9, rx: 2, transform: `rotate(${tilt} 0 -3.4)`, class: 'fs-prof__nacelle'}),
    svg(document, 'path', {d: 'M-8.5 -12.6 H8.5', transform: `rotate(${tilt} 0 -3.4)`, class: 'fs-prof__rotor'}));
  return g;
}

function deck(document, x, name, ground, pad, anchor) {
  const g = svg(document, 'g', {class: 'fs-prof__deck'});
  const tx = x + (anchor === 'middle' ? 0 : anchor === 'start' ? -pad : pad);
  g.append(svg(document, 'rect', {x: x - pad, y: ground, width: pad * 2, height: 8, rx: 2}),
    svg(document, 'path', {d: `M${x - pad} ${ground} H${x + pad}`, class: 'fs-prof__pad'}),
    svg(document, 'text', {x: tx, y: ground + 24, 'text-anchor': anchor}, name));
  return g;
}

// Adapt the plot to the actual editor width. The five horizontal spans are schematic.
// Heights use one linear scale even when two labels need separate callouts. A card with room to spare gives a `height`.
export const profileHeight = width => Math.max(188, Math.min(296, Math.round(width * .31)));
export function drawProfile(document, plan, {names, onSpan, presets, width = 1000, height = 0} = {}) {
  const geometry = profileGeometry(plan, presets), {x, points, out, back, start, conversion, reverse} = geometry;
  const ceiling = Math.max(1, ...points.map(point => point[1]));
  const w = Math.max(186, Math.min(1160, Math.round(width)));
  const h = Math.max(profileHeight(w), height);
  const compact = w < 620, small = w < 380, ground = h - 32, top = compact ? 46 : 48;
  const left = w < 300 ? 54 : compact ? 66 : 82, right = w - (small ? 18 : compact ? 34 : 60);
  const xOf = px => left + (px - LEFT) / (RIGHT - LEFT) * (right - left);
  const yOf = metres => ground - (ground - top) * Math.max(0, metres) / ceiling;
  const root = svg(document, 'svg', {class: 'fs-prof', viewBox: `0 0 ${w} ${h}`, role: 'img'});
  // A title names the image in the language of the rest of the editor.
  root.append(svg(document, 'title', {}, `비행 경로, 순항 전환 ${out?.id ?? '직접 설정'}, 출발지 정지 비행 ${start} m, 순항 ${plan.cruise_altitude_m} m, 착륙 전환 ${back?.id ?? '직접 설정'}, 도착지 정지 비행 ${plan.arrival_altitude_m} m`));
  const at = ([px, height]) => `${xOf(px).toFixed(1)} ${yOf(height).toFixed(1)}`;
  const box = span => ({x: xOf(span.from), width: xOf(span.to) - xOf(span.from), y: 5, height: ground - 5});
  for (const span of geometry.spans) {
    const carry = span.id === 'cruise' ? 'wing' : ['conversion','return'].includes(span.id) ? 'transition' : 'rotor';
    root.append(svg(document, 'rect', {...box(span), class: 'fs-prof__band', 'data-carry': carry}));
  }
  // Height marks at the heights this plan uses.
  const marks = [...new Set([start, plan.cruise_altitude_m, plan.arrival_altitude_m, out?.rotorEnd, out?.wingEntry,
    back?.rotorEnd, back?.wingEntry].filter(Number.isFinite))].sort((a, b) => a - b);
  const tick = small ? left - 12 : left - 26, spacing = compact ? 17 : 19;
  let previous = Infinity;
  for (const [index, metres] of marks.entries()) {
    const level = yOf(metres);
    const y = Math.max(top + (marks.length - index - 1) * spacing, Math.min(level, previous - spacing));
    previous = y;
    root.append(svg(document, 'path', {d: `M${tick + 2} ${y} L${left - 2} ${level} H${right + 5}`, fill: 'none', class: 'fs-prof__grid'}),
      svg(document, 'text', {x: tick, y: y + 4, 'text-anchor': 'end', class: 'fs-prof__tick'}, metres + ' m'));
  }
  const pad = small ? 12 : compact ? 17 : 23;
  root.append(svg(document, 'path', {d: `M${left - pad} ${ground} H${right + pad}`, class: 'fs-prof__ground'}),
    deck(document, left, names?.origin ?? '출발', ground, pad, compact ? 'start' : 'middle'),
    deck(document, right, names?.destination ?? '도착', ground, pad, compact ? 'end' : 'middle'));
  root.append(svg(document, 'path', {d: 'M' + points.map(at).join(' L'), class: 'fs-prof__line'}));

  const [outX, outHeight] = conversion[12], [backX, backHeight] = reverse[12];
  const mid = (x.cruiseStart + x.cruiseEnd) / 2;
  const label = (text, px, y) => root.append(svg(document, 'text', {
    x: xOf(px), y, 'text-anchor': 'middle', class: 'fs-prof__label'}, text));
  const craft = (px, height, tilt) => {
    const plane = aircraft(document, xOf(px), yOf(height) - 4, tilt);
    if (compact) plane.setAttribute('transform', plane.getAttribute('transform') + (small ? ' scale(.58)' : ' scale(.78)'));
    root.append(plane);
  };
  if (!compact) {
    if (w >= 720 || start < ceiling * .7) label('정지 비행', x.hover, yOf(start) - 25);
    craft(x.hover, start, 0);
  }
  // The controls below always carry the complete phase names.
  label(small ? out?.id ?? '출발' : (out ? out.id + ' 순항 전환' : '순항 전환'), outX, 21);
  label('순항', mid, 21);
  label(small ? back?.id ?? '도착' : (back ? back.id + ' 착륙 전환' : '착륙 전환'), backX, 21);
  craft(outX, outHeight, 45);
  craft(mid, plan.cruise_altitude_m, 90);
  craft(backX, backHeight, 45);
  if (onSpan) {
    for (const span of geometry.spans) {
      const hit = svg(document, 'rect', {...box(span), class: 'fs-prof__hit', 'data-span': span.id});
      hit.addEventListener?.('click', () => onSpan(span.id));
      root.append(hit);
    }
  }
  return root;
}

// The mode cards' scenes. Both are drawn here from shapes, in the scene colours of flight_sim.css (light and dark).
// A KP-2 seen from the side, nose to the right: cabin pod, wing, V-tail, the rear lift rotor on its boom, and the
// front nacelle on its hinge (`tilt` 0 stands it up for the hover, 90 lays it forward for the wing).
function sideCraft(document, {x, y, s = 1, tilt = 0, gear = false}) {
  const g = svg(document, 'g', {class: 'fs-scene__craft', transform: `translate(${x} ${y}) scale(${s})`});
  const cruising = tilt >= 80;
  g.append(svg(document, 'rect', {x: -36, y: -16, width: 4, height: 9, rx: 1.5, class: 'fs-scene__pylon'}),
    cruising ? svg(document, 'path', {d: 'M-47 -17 H-21', class: 'fs-scene__blade'})
      : svg(document, 'ellipse', {cx: -34, cy: -17.5, rx: 20, ry: 2.6, class: 'fs-scene__disc'}),
    svg(document, 'path', {d: 'M-46 -5 L-60 -30 L-53 -31 L-38 -6Z', class: 'fs-scene__tail'}));
  if (gear) {
    g.append(svg(document, 'path', {d: 'M-20 6 V13 M36 6 V13', class: 'fs-scene__strut'}),
      svg(document, 'circle', {cx: -20, cy: 14, r: 2.8, class: 'fs-scene__wheel'}), svg(document, 'circle', {cx: 36, cy: 14, r: 2.8, class: 'fs-scene__wheel'}));
  }
  g.append(svg(document, 'path', {d: 'M-60 -4 C-46 -8 -24 -13 6 -14 C30 -15 48 -10 58 -3 C61 0 58 5 47 7 L-28 7 C-44 6 -55 2 -60 -4Z', class: 'fs-scene__body'}),
    svg(document, 'path', {d: 'M-42 1 C-10 -1 22 -1 52 2 L51 4.4 C20 2.4 -10 3.2 -42 4Z', class: 'fs-scene__stripe'}),
    svg(document, 'path', {d: 'M21 -11.6 C34 -12 45 -8 52 -2.4 L25 -2.4Z', class: 'fs-scene__glass'}));
  for (const wx of [-8, 2, 12]) g.append(svg(document, 'rect', {x: wx, y: -10, width: 7, height: 5, rx: 1.8, class: 'fs-scene__glass'}));
  g.append(svg(document, 'path', {d: 'M-14 -6 C-2 -10 16 -10 26 -7.2 C16 -5 -2 -4 -14 -6Z', class: 'fs-scene__wing'}));
  const nacelle = svg(document, 'g', {transform: `translate(18 -8) rotate(${tilt})`});
  nacelle.append(svg(document, 'rect', {x: -3.6, y: -24, width: 7.2, height: 27, rx: 3.6, class: 'fs-scene__nacelle'}),
    svg(document, 'ellipse', {cx: 0, cy: -26, rx: 28, ry: 2.8, class: 'fs-scene__disc'}),
    svg(document, 'circle', {cx: 0, cy: -26, r: 2.4, class: 'fs-scene__hub'}));
  g.append(nacelle);
  return g;
}

// A key cap with its letter.
function keyCap(document, x, y, text) {
  const g = svg(document, 'g', {class: 'fs-scene__key'});
  g.append(svg(document, 'rect', {x: x - 12, y: y - 12, width: 24, height: 24, rx: 5, class: 'fs-scene__key-top'}),
    svg(document, 'text', {x, y: y + 4.5, 'text-anchor': 'middle', class: 'fs-scene__key-text'}, text));
  return g;
}

function plainScene() {
  return {class: 'fs-scene', viewBox: '0 0 480 220', 'aria-hidden': 'true'};
}

// The mode card of the flight tests: the mission from deck to deck, each part named and drawn in the colour of
// what carries the aircraft (rotor, transition, wing), with the aircraft as it flies each.
export function profileSketch(document) {
  const root = svg(document, 'svg', plainScene());
  root.append(svg(document, 'path', {d: 'M14 184 H466', class: 'fs-scene__ground'}));
  for (const [cx, name] of [[60, '잠실'], [420, '도착지']]) {
    root.append(svg(document, 'rect', {x: cx - 30, y: 184, width: 60, height: 8, rx: 2, class: 'fs-scene__deck'}),
      svg(document, 'text', {x: cx, y: 210, 'text-anchor': 'middle', class: 'fs-scene__name'}, name));
  }
  const legs = [['rotor', 'M60 184 V128'], ['transition', 'M60 128 C96 128 118 62 166 60'], ['wing', 'M166 60 H314'],
    ['transition', 'M314 60 C362 62 384 128 420 128'], ['rotor', 'M420 128 V184']];
  for (const [kind, d] of legs) root.append(svg(document, 'path', {d, class: 'fs-scene__leg', 'data-carry': kind}));
  for (const [cx, cy] of [[60, 128], [166, 60], [314, 60], [420, 128]]) root.append(svg(document, 'circle', {cx, cy, r: 4, class: 'fs-scene__dot'}));
  [['수직 이륙', 74, 166, 'start'], ['순항 전환', 96, 70, 'end'], ['순항', 240, 30, 'middle'], ['착륙 전환', 384, 70, 'start'], ['수직 착륙', 406, 166, 'end']]
    .forEach(([text, tx, ty, anchor]) => root.append(svg(document, 'text', {x: tx, y: ty, 'text-anchor': anchor, class: 'fs-scene__label'}, text)));
  // On the line: nacelles up in the climb, half over in the transition, forward in the cruise.
  root.append(sideCraft(document, {x: 60, y: 146, s: 0.42, tilt: 0}),
    sideCraft(document, {x: 112, y: 90, s: 0.42, tilt: 45}),
    sideCraft(document, {x: 240, y: 54, s: 0.56, tilt: 90}));
  return root;
}

// The mode card of the manual flight: the KP-2 in a hover over the Jamsil deck, and the keys that fly it.
export function pilotSketch(document, touch = false) {
  const root = svg(document, 'svg', plainScene());
  root.append(svg(document, 'path', {d: 'M14 184 H466', class: 'fs-scene__ground'}),
    svg(document, 'rect', {x: 70, y: 184, width: 170, height: 8, rx: 2, class: 'fs-scene__deck'}),
    svg(document, 'path', {d: 'M155 160 V180', class: 'fs-scene__hover'}),
    svg(document, 'text', {x: 155, y: 210, 'text-anchor': 'middle', class: 'fs-scene__name'}, '잠실'));
  root.append(sideCraft(document, {x: 150, y: 116, s: 1.3, tilt: 0, gear: true}));
  if (touch) {
    for (const [x, label] of [[319,'고도와 회전'], [416,'전후와 좌우']]) {
      root.append(svg(document,'circle',{cx:x,cy:107,r:39,class:'fs-scene__key-top'}),
        svg(document,'path',{d:`M${x-33} 107 h66 M${x} 74 v66`,class:'fs-scene__hover'}),
        svg(document,'circle',{cx:x,cy:107,r:12,class:'fs-scene__dot'}),
        svg(document,'text',{x,y:167,'text-anchor':'middle',class:'fs-scene__name'},label));
    }
    return root;
  }
  // W and S climb and sink, A and D turn, the arrows move, T tilts the nacelles.
  const rows = [[['W', 'S'], '상승 하강'], [['A', 'D'], '방향'], [['↑', '↓', '←', '→'], '이동'], [['T'], '틸트']];
  rows.forEach(([caps, name], row) => {
    const y = 48 + row * 38;
    caps.forEach((cap, i) => root.append(keyCap(document, 304 + i * 30, y, cap)));
    root.append(svg(document, 'text', {x: 304 + caps.length * 30 - 2, y: y + 4.5, class: 'fs-scene__label'}, name));
  });
  return root;
}

// The wind against the route, seen from above: the route's line, and an arrow blowing along the wind.
export function drawWindRose(document, {fromDeg, speed, routeDeg = 271}) {
  const root = svg(document, 'svg', {class: 'fs-rose', viewBox: '-60 -60 120 120', role: 'img', 'aria-label': `풍향 ${Math.round(fromDeg)}°, 풍속 ${speed} m/s`});
  root.append(svg(document, 'circle', {r: 46, class: 'fs-rose__ring'}));
  for (const [text, tx, ty] of [['N', 0, -50], ['E', 52, 4], ['S', 0, 57], ['W', -52, 4]]) root.append(svg(document, 'text', {x: tx, y: ty, 'text-anchor': 'middle', class: 'fs-rose__tick'}, text));
  const way = (routeDeg - 90) * Math.PI / 180;
  root.append(svg(document, 'path', {d: `M${(-34 * Math.cos(way)).toFixed(1)} ${(-34 * Math.sin(way)).toFixed(1)} L${(34 * Math.cos(way)).toFixed(1)} ${(34 * Math.sin(way)).toFixed(1)}`, class: 'fs-rose__route'}),
    svg(document, 'circle', {cx: (34 * Math.cos(way)).toFixed(1), cy: (34 * Math.sin(way)).toFixed(1), r: 3.5, class: 'fs-rose__goal'}));
  if (speed > 0) {
    // The arrow starts where the wind comes from and points the way it blows; its length follows the speed.
    const length = 16 + Math.min(15, speed) * 1.6;
    const arrow = svg(document, 'g', {class: 'fs-rose__wind', transform: `rotate(${fromDeg})`});
    arrow.append(svg(document, 'path', {d: `M0 -44 V${-44 + length}`}), svg(document, 'path', {d: `M-5 ${-44 + length - 7} L0 ${-44 + length} L5 ${-44 + length - 7}`}));
    root.append(arrow);
  }
  return root;
}
