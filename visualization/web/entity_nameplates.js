// Digital/Visualization: the nameplate an aircraft carries on the map.
//
// A Cesium label is text on a plain rectangle, in one font and one colour. A
// nameplate is drawn instead: the callsign in the weight of a name, and beside
// it the operating status in a lighter hand behind a dot of its tone, on one
// rounded plate with a hairline edge. It is one line tall, so the plates of a
// crowded deck fit beside one another where two-line boxes pushed each other
// out, which is most of what made names come and go.
//
// The plate is two pictures side by side: the name and the status. A status has
// about sixteen words and a name is that of a flight, or of an aircraft at its
// stand: one small picture for each that was near enough to be read. One picture
// per name-and-status pair would grow with every phase every flight passed
// through. Under a screen copy (below) names of one width share an empty plate.
//
// It follows the theme like every panel over the scene (DESIGN.md "바깥과 안"):
// a light plate on the light theme, a dark one on the dark, both opaque so the
// two halves meet without a seam. Colours are read from the design tokens.
//
// To the scene it stands where a label stood: `text`, `show`, `position`,
// `pixelOffset`, `fillColor` (whose alpha is the fade) and
// `disableDepthTestDistance` mean what they mean on a Cesium label, and
// `pixelOffset` places the text origin with the same 8 x 4 padding around it, so
// the collision and whole-label occlusion code is the same for both.
//
// On a phone or a tablet the map's drawing buffer is kept coarser than the screen (display_resolution.js: one
// and an eighth to two buffer pixels a point, and down to half of that when frames run short), and a plate drawn
// in that buffer is stretched back up with it: the names read as blocks (the operator's iPhone, 2026-12-17). There
// the plates are also laid over the map as elements of the page (`overlay`), placed each frame where the scene
// draws them, so their text is set at the screen's own resolution whatever the buffer is. The drawn plate stays
// under its copy, all but unseen, because it is what a tap picks and what the occlusion test reads.
import {UAM_STATUS_WORDS} from './entity_labels.js';

export const PLATE_HEIGHT = 22;
export const PLATE_PADDING = Object.freeze({x: 8, y: 4});
const PAD = 9, SEAM = 8, DOT = 6, DOT_GAP = 5, RADIUS = 6, OVERLAP = 1;
const NAME_FONT = '600 12px', STATUS_FONT = '500 11px';
const OWNED_PREFIX = '내 조종 ';

// The tone of a status word: what the dot beside it says before it is read.
const TONES = {
  flying: ['이륙', '순항 전환', '순항', '착륙 전환', '접근 재개', '착륙', '비행 중', '수직 비행', '전환 중'],
  ground: ['지상 이동', '출발 지상이동', '도착 지상이동'],
  waiting: ['공중 대기', '지상 대기', '지상 이동 감속'],
  charging: ['충전', '충전 중'],
  ready: ['충전 완료'],
};
const TONE_OF = new Map(Object.entries(TONES).flatMap(([tone, words]) => words.map(word => [word, tone])));
export const statusTone = status => TONE_OF.get(status) ?? 'idle';

// A label's text as the plate reads it. One line is a name unless it is a
// status word: the scene can be asked to show either alone.
export function plateParts(text) {
  const [first = '', second = ''] = String(text ?? '').split('\n');
  const owned = first.startsWith(OWNED_PREFIX);
  if (second) return {name: first, status: second, owned};
  return UAM_STATUS_WORDS.has(first) ? {name: '', status: first, owned: false} : {name: first, status: '', owned};
}

const LIGHT = {ground: '#ffffff', edge: 'rgba(20,33,43,.30)', seam: 'rgba(20,33,43,.14)', name: '#14212b', status: '#3f505d',
  accent: '#0b6fb8', onAccent: '#ffffff', idle: '#7d8b93', flying: '#0b6fb8', ground_: '#1d5f96', waiting: '#b07400',
  charging: '#0e8f8a', ready: '#1e7b4f'};
const DARK = {ground: '#1a242d', edge: 'rgba(233,241,245,.34)', seam: 'rgba(233,241,245,.16)', name: '#e9f1f5', status: '#c0d7df',
  accent: '#45bdf2', onAccent: '#06202e', idle: '#a9b8c0', flying: '#45bdf2', ground_: '#9ccdf0', waiting: '#e5c394',
  charging: '#7fd6d0', ready: '#a9e3c0'};
const TOKENS = {ground: '--adt-color-surface-overlay-solid', name: '--adt-color-text-1', status: '--adt-color-text-2',
  accent: '--adt-color-accent', onAccent: '--adt-color-on-accent', idle: '--adt-color-status-idle',
  ground_: '--adt-color-status-info', ready: '--adt-color-status-ok'};
const FONT_FALLBACK = '"Pretendard Variable",Pretendard,"Segoe UI","Malgun Gothic",sans-serif';
// What is left of a drawn plate under its screen copy: too faint to see, enough to be picked (Cesium drops a
// billboard's pixel from the pick below 0.005).
export const UNDER_COPY_ALPHA = 0.02;
const LAYER_CLASS = 'aerodt-nameplates', STYLE_ID = 'aerodt-nameplate-style';
// The copy is the drawn plate's own geometry: 22 high, 6 round, the same pads, weights and sizes.
const LAYER_CSS = `
.${LAYER_CLASS}{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0}
.${LAYER_CLASS}[hidden]{display:none}
.aerodt-nameplate{position:absolute;left:0;top:0;display:flex;box-sizing:border-box;height:${PLATE_HEIGHT}px;
  border-radius:${RADIUS}px;background:var(--plate-ground);box-shadow:inset 0 0 0 1px var(--plate-edge);
  font-family:var(--plate-font);line-height:${PLATE_HEIGHT}px;white-space:nowrap;will-change:transform,opacity;
  -webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none}
.aerodt-nameplate[data-marked=true]{box-shadow:inset 0 0 0 2px var(--plate-accent)}
.aerodt-nameplate__name{box-sizing:border-box;flex:none;overflow:hidden;padding-left:${PAD}px;
  font-weight:600;font-size:12px;color:var(--plate-name)}
.aerodt-nameplate[data-owned=true]{box-shadow:inset 0 0 0 2px var(--plate-accent)}
.aerodt-nameplate[data-owned=true] .aerodt-nameplate__name{background:var(--plate-accent);color:var(--plate-on-accent);
  border-radius:${RADIUS}px 0 0 ${RADIUS}px}
.aerodt-nameplate[data-owned=true] .aerodt-nameplate__name:only-child{border-radius:${RADIUS}px}
.aerodt-nameplate__status{position:relative;box-sizing:border-box;flex:none;display:flex;align-items:center;overflow:hidden;
  padding-left:${PAD}px;font-weight:500;font-size:11px;color:var(--plate-status)}
.aerodt-nameplate__name+.aerodt-nameplate__status{margin-left:-${OVERLAP}px;padding-left:${SEAM}px}
.aerodt-nameplate__name+.aerodt-nameplate__status::before{content:"";position:absolute;left:0;top:5px;bottom:5px;width:1px;
  background:var(--plate-seam)}
.aerodt-nameplate__status i{flex:none;width:${DOT}px;height:${DOT}px;margin-right:${DOT_GAP}px;border-radius:50%;background:var(--tone)}
`;

// A width for a screen with no canvas to measure on (a test): Hangul is about
// as wide as it is tall, Latin about six tenths of that.
const roughWidth = (text, size) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? size : size * .6), 0);

export class NameplateCollection {
  // `overlay`: the element over the map (the viewer's container) to lay the screen-resolution copies in; given on
  // a phone or a tablet (entity_scene.js). Without it the plates are the drawn ones alone, as on a desktop.
  constructor(C, {scene = null, document = globalThis.document, overlay = null} = {}) {
    Object.assign(this, {C, document});
    this.billboards = new C.BillboardCollection(scene ? {scene} : undefined);
    this.layer = null;
    this.plates = new Set(); this.images = new Map(); this.widths = new Map();
    this.words = new Map(); this.translate = text => text;
    this.palette = null; this.generation = 0; this.measurer = null;
    const view = document?.defaultView ?? globalThis;
    // Drawn, not styled: a theme change or a late web font has to be heard.
    if (view.MutationObserver && document?.documentElement) {
      this.themes = new view.MutationObserver(() => this.restyle());
      this.themes.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
    }
    document?.fonts?.ready?.then?.(() => this.restyle()).catch?.(() => {});
    if (overlay && scene?.postRender && document?.createElement) this.layOver(overlay, scene);
  }
  // ---- the screen-resolution copies ---------------------------------------
  layOver(host, scene) {
    const d = this.document;
    if (!d.getElementById?.(STYLE_ID)) {
      const style = d.createElement('style');
      style.id = STYLE_ID; style.textContent = LAYER_CSS;
      (d.head ?? d.documentElement)?.append(style);
    }
    const layer = this.layer = d.createElement('div');
    layer.className = LAYER_CLASS; layer.setAttribute('aria-hidden', 'true');
    host.append(layer);
    this.scene = scene; this.scratch = this.C.Cartesian2 ? new this.C.Cartesian2() : undefined;
    // Placed in the frame that drew the scene, so the copies and the map move as one picture.
    this.stopFrame = scene.postRender.addEventListener(() => this.placeCopies());
    this.paintLayer();
  }
  paintLayer() {
    if (!this.layer) return;
    const palette = this.colours(), style = this.layer.style;
    for (const [name, value] of [['ground', palette.ground], ['edge', palette.edge], ['seam', palette.seam], ['name', palette.name],
      ['status', palette.status], ['accent', palette.accent], ['on-accent', palette.onAccent], ['font', palette.font]]) {
      style.setProperty('--plate-' + name, value);
    }
  }
  // The copies as they stand now, as one unmoving element: a still of the map (a far pick on a phone, globe.js
  // holdPicture) carries it, because the still is a picture of the drawing buffer and the names are not in it.
  still() {
    if (!this.layer?.cloneNode) return null;
    const copy = this.layer.cloneNode(true);
    copy.style.zIndex = '2';
    return copy;
  }
  placeCopies() {
    const layer = this.layer;
    if (!layer) return;
    const shown = this.billboards.show !== false;
    if (layer.hidden === shown) layer.hidden = !shown;
    if (!shown) return;
    const transforms = this.C.SceneTransforms;
    const project = transforms?.worldToWindowCoordinates ?? transforms?.wgs84ToWindowCoordinates;
    if (!project) return;
    const ratio = (this.document?.defaultView ?? globalThis).devicePixelRatio || 1;
    for (const plate of this.plates) plate.placeCopy(project, this.scene, ratio, this.scratch);
  }
  get show() {return this.billboards.show !== false;}
  set show(value) {this.billboards.show = Boolean(value);}
  get length() {return this.plates.size;}
  get values() {return [...this.plates];}
  add(options = {}) {
    const plate = new Nameplate(this, options);
    this.plates.add(plate);
    return plate;
  }
  remove(plate) {
    if (!plate || !this.plates.delete(plate)) return false;
    plate.release();
    return true;
  }
  destroy() {
    this.themes?.disconnect();
    for (const plate of [...this.plates]) this.remove(plate);
    this.stopFrame?.(); this.stopFrame = null;
    this.layer?.remove(); this.layer = null;
  }
  // What a plate says in the language of the page: a status, and the 내 조종 before a name. Each text is looked up when
  // it first comes, not every frame. Never translate callsigns or use rendered text to choose a colour.
  word(text) {
    if (!this.words.has(text)) this.words.set(text, this.translate(text) || text);
    return this.words.get(text);
  }
  setStatusWords(translate) {
    this.translate = translate;
    const before = this.words;
    this.words = new Map();
    if ([...before].some(([text, said]) => this.word(text) !== said)) this.restyle();
  }
  // The theme changed or the font arrived: every picture is stale. The atlas
  // keeps the old ones (it cannot give them back), which is two small sets.
  restyle() {
    this.palette = null; this.widths.clear(); this.generation++;
    this.paintLayer();
    for (const plate of this.plates) plate.repaint();
  }

  // ---- measuring -----------------------------------------------------------
  colours() {
    if (this.palette) return this.palette;
    const root = this.document?.documentElement, view = this.document?.defaultView ?? globalThis;
    const light = root?.getAttribute?.('data-theme') === 'light';
    const style = root && view.getComputedStyle ? view.getComputedStyle(root) : null;
    const palette = {...(light ? LIGHT : DARK), key: light ? 'light' : 'dark'};
    for (const [name, token] of Object.entries(TOKENS)) {
      const value = style?.getPropertyValue(token)?.trim();
      // A translucent token would show the map through one half of the plate and not the other.
      if (value && /^#[0-9a-f]{6}$/i.test(value)) palette[name] = value;
    }
    palette.font = style?.getPropertyValue('--adt-font')?.trim() || FONT_FALLBACK;
    return this.palette = palette;
  }
  context() {
    if (this.measurer !== null) return this.measurer || null;
    let context = null;
    try {context = this.document?.createElement?.('canvas')?.getContext?.('2d') ?? null;} catch {}
    this.measurer = context ?? false;
    return context;
  }
  textWidth(text, font, size) {
    const key = `${font}|${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      const context = this.context();
      if (context) {context.font = `${font} ${this.colours().font}`; width = context.measureText(text).width;}
      else width = roughWidth(text, size);
      this.widths.set(key, width = Math.ceil(width));
    }
    return width;
  }
  // The two halves of a plate and how wide each is.
  layout(text) {
    const {name: said, status, owned} = plateParts(text), name = owned ? this.word(said) : said;
    const nameWidth = name ? PAD + this.textWidth(name, NAME_FONT, 12) + (status ? SEAM : PAD) : 0;
    const statusWidth = status ? (name ? SEAM : PAD) + DOT + DOT_GAP + this.textWidth(this.word(status), STATUS_FONT, 11) + PAD : 0;
    return {name, status, owned, nameWidth, statusWidth, width: nameWidth + statusWidth, height: name || status ? PLATE_HEIGHT : 0};
  }
  // The size of the plate a label of this text would be, for laying names out before any is made.
  measure(text) {
    const {width, height} = this.layout(text);
    return {width, height};
  }

  // ---- drawing -------------------------------------------------------------
  image(kind, text, {caps, owned = false, marked = false}) {
    const palette = this.colours();
    // Nobody reads the drawn plate under its copy: a phone keeps one for each width, not one for each flight of the day.
    const blank = Boolean(this.layer) && kind === 'name', shape = blank ? this.textWidth(text, NAME_FONT, 12) + ' wide' : text;
    const id = `plate:${palette.key}:${this.generation}:${kind}:${caps}:${owned ? 1 : 0}${marked ? 1 : 0}:${shape}`;
    if (this.images.has(id)) return this.images.get(id);
    let canvas = null;
    try {canvas = this.document?.createElement?.('canvas') ?? null;} catch {}
    const context = canvas?.getContext?.('2d');
    const view = this.document?.defaultView ?? globalThis;
    const ratio = Math.max(2, Math.ceil(view.devicePixelRatio || 1));
    const width = kind === 'name' ? PAD + this.textWidth(text, NAME_FONT, 12) + (caps === 'left' ? SEAM : PAD)
      : (caps === 'right' ? SEAM : PAD) + DOT + DOT_GAP + this.textWidth(this.word(text), STATUS_FONT, 11) + PAD;
    const entry = {id, canvas: context ? canvas : null, width, height: PLATE_HEIGHT};
    this.images.set(id, entry);
    if (!context) return entry;
    canvas.width = width * ratio; canvas.height = PLATE_HEIGHT * ratio;
    context.scale(ratio, ratio);
    const left = caps !== 'right' ? RADIUS : 0, right = caps !== 'left' ? RADIUS : 0;
    const filled = kind === 'name' && owned;
    const outline = inset => {
      context.beginPath();
      // A flat end runs off the picture, so its stroke is never drawn: only the top and bottom lines cross the join.
      const y0 = inset, y1 = PLATE_HEIGHT - inset, x = left ? inset : -4, x1 = right ? width - inset : width + 4;
      const rl = Math.max(0, left - inset), rr = Math.max(0, right - inset);
      context.moveTo(x + rl, y0); context.lineTo(x1 - rr, y0);
      if (rr) context.arcTo(x1, y0, x1, y0 + rr, rr); else context.lineTo(x1, y0);
      context.lineTo(x1, y1 - rr);
      if (rr) context.arcTo(x1, y1, x1 - rr, y1, rr); else context.lineTo(x1, y1);
      context.lineTo(x + rl, y1);
      if (rl) context.arcTo(x, y1, x, y1 - rl, rl); else context.lineTo(x, y1);
      context.lineTo(x, y0 + rl);
      if (rl) context.arcTo(x, y0, x + rl, y0, rl); else context.lineTo(x, y0);
      context.closePath();
    };
    outline(0); context.fillStyle = filled ? palette.accent : palette.ground; context.fill();
    // The edge is stroked just inside the shape, and only where the plate ends:
    // across the join the two halves share one top and one bottom line.
    context.save(); outline(0); context.clip();
    context.lineWidth = marked || filled ? 2 : 1; context.strokeStyle = marked || filled ? palette.accent : palette.edge;
    outline(context.lineWidth / 2); context.stroke();
    context.restore();
    context.textBaseline = 'middle'; context.textAlign = 'left';
    if (kind === 'name') {
      context.font = `${NAME_FONT} ${palette.font}`; context.fillStyle = filled ? palette.onAccent : palette.name;
      if (!blank) context.fillText(text, PAD, PLATE_HEIGHT / 2 + .5);
    } else {
      const start = caps === 'right' ? SEAM : PAD;
      if (caps === 'right') {context.fillStyle = palette.seam; context.fillRect(0, 5, 1, PLATE_HEIGHT - 10);}
      context.fillStyle = palette[statusTone(text) === 'ground' ? 'ground_' : statusTone(text)] ?? palette.idle;
      context.beginPath(); context.arc(start + DOT / 2, PLATE_HEIGHT / 2, DOT / 2, 0, Math.PI * 2); context.fill();
      context.font = `${STATUS_FONT} ${palette.font}`; context.fillStyle = palette.status;
      context.fillText(this.word(text), start + DOT + DOT_GAP, PLATE_HEIGHT / 2 + .5);
    }
    return entry;
  }
}

class Nameplate {
  constructor(collection, {id, position, text = '', pixelOffset, fillColor, show = true, disableDepthTestDistance} = {}) {
    Object.assign(this, {collection, id});
    this.parts = [null, null]; this.shown = show !== false; this.alpha = 1; this.marked_ = false;
    this.position_ = position ?? null; this.offset = pixelOffset ?? new collection.C.Cartesian2(0, 0);
    this.depth = disableDepthTestDistance;
    this.text_ = null; this.nameWidth = 0; this.size = {width: 0, height: 0};
    if (fillColor?.alpha !== undefined) this.alpha = fillColor.alpha;
    this.text = text;
  }
  get text() {return this.text_ ?? '';}
  set text(value) {
    value = String(value ?? '');
    if (value === this.text_) return;
    this.text_ = value;
    this.repaint();
  }
  // The selected aircraft's plate carries the accent on its edge.
  get marked() {return this.marked_;}
  set marked(value) {
    value = Boolean(value);
    if (value === this.marked_) return;
    this.marked_ = value; this.repaint();
  }
  repaint() {
    const {collection} = this, layout = collection.layout(this.text);
    const wanted = [
      layout.name ? collection.image('name', layout.name, {caps: layout.status ? 'left' : 'both', owned: layout.owned, marked: this.marked_}) : null,
      layout.status ? collection.image('status', layout.status, {caps: layout.name ? 'right' : 'both', marked: this.marked_}) : null];
    this.nameWidth = layout.nameWidth; this.size = {width: layout.width, height: layout.height};
    wanted.forEach((entry, index) => {
      let part = this.parts[index];
      if (!entry) {if (part) {collection.billboards.remove(part); this.parts[index] = null;} return;}
      if (!part) {
        const C = collection.C;
        part = this.parts[index] = collection.billboards.add({id: this.id, position: this.position_, show: false,
          horizontalOrigin: C.HorizontalOrigin?.LEFT, verticalOrigin: C.VerticalOrigin?.BOTTOM,
          disableDepthTestDistance: this.depth, eyeOffset: this.eye});
      }
      if (part.imageKey !== entry.id) {
        part.imageKey = entry.id;
        // Cesium keeps one copy of a picture per id, however many plates show it.
        if (entry.canvas && part.setImage) part.setImage(entry.id, entry.canvas); else part.image = entry.canvas ?? entry.id;
        part.width = entry.width; part.height = entry.height;
      }
    });
    this.paintCopy(layout);
    this.place(); this.tint(); this.reveal();
  }
  // The copy of this plate on the page (NameplateCollection.layOver): made once, rewritten only when what it
  // says changes, and moved each frame by placeCopy.
  paintCopy(layout) {
    const {collection} = this, layer = collection.layer;
    if (!layer) return;
    const d = collection.document, palette = collection.colours();
    const status = layout.status ? collection.word(layout.status) : '';
    const key = `${collection.generation}|${layout.name}|${status}|${layout.owned ? 1 : 0}${this.marked_ ? 1 : 0}`;
    if (!layout.name && !layout.status) {this.node?.remove(); this.node = null; this.nodeKey = null; return;}
    if (!this.node) {
      this.node = d.createElement('div'); this.node.className = 'aerodt-nameplate';
      this.node.style.display = 'none'; this.copyShown = false; this.copyTransform = this.copyOpacity = null;
      layer.append(this.node);
    }
    if (key === this.nodeKey) return;
    this.nodeKey = key;
    const node = this.node, parts = [];
    node.setAttribute('data-marked', String(this.marked_)); node.setAttribute('data-owned', String(Boolean(layout.owned)));
    if (layout.name) {
      const name = d.createElement('span');
      name.className = 'aerodt-nameplate__name'; name.textContent = layout.name; name.style.width = layout.nameWidth + 'px';
      parts.push(name);
    }
    if (layout.status) {
      const part = d.createElement('span'), dot = d.createElement('i'), tone = statusTone(layout.status);
      part.className = 'aerodt-nameplate__status'; part.style.width = layout.statusWidth + 'px';
      part.style.setProperty('--tone', palette[tone === 'ground' ? 'ground_' : tone] ?? palette.idle);
      part.append(dot, d.createTextNode(status));
      parts.push(part);
    }
    node.replaceChildren(...parts);
  }
  placeCopy(project, scene, ratio, scratch) {
    const node = this.node;
    if (!node) return;
    const at = this.shown && this.text_ && this.alpha > .01 && this.position_ ? project(scene, this.position_, scratch) : null;
    if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) {
      if (this.copyShown) {node.style.display = 'none'; this.copyShown = false;}
      return;
    }
    // Whole device pixels: text that lands between two is set soft, and softer again each frame it moves.
    const x = Math.round((at.x + (this.offset?.x ?? 0) - PLATE_PADDING.x) * ratio) / ratio;
    const y = Math.round((at.y + (this.offset?.y ?? 0) + PLATE_PADDING.y - PLATE_HEIGHT) * ratio) / ratio;
    const transform = `translate3d(${x}px,${y}px,0)`;
    if (transform !== this.copyTransform) {node.style.transform = transform; this.copyTransform = transform;}
    const opacity = String(Math.round(this.alpha * 100) / 100);
    if (opacity !== this.copyOpacity) {node.style.opacity = opacity; this.copyOpacity = opacity;}
    if (!this.copyShown) {node.style.display = ''; this.copyShown = true;}
  }
  place() {
    const C = this.collection.C, x = (this.offset?.x ?? 0) - PLATE_PADDING.x, y = (this.offset?.y ?? 0) + PLATE_PADDING.y;
    const [name, status] = this.parts;
    if (name) name.pixelOffset = new C.Cartesian2(x, y);
    // The status half starts a pixel inside the name half, so no gap can open between them at a fractional position.
    if (status) status.pixelOffset = new C.Cartesian2(x + (name ? this.nameWidth - OVERLAP : 0), y);
  }
  tint() {
    // Under a screen copy the drawn plate is all but unseen: it is there to be picked.
    const colour = this.collection.C.Color.WHITE.withAlpha(this.collection.layer ? this.alpha * UNDER_COPY_ALPHA : this.alpha);
    for (const part of this.parts) if (part) part.color = colour;
  }
  reveal() {for (const part of this.parts) if (part) part.show = this.shown && Boolean(this.text);}
  // A shift in the eye plane: it holds the plate of a followed aircraft on whole pixels (flight_layer.js).
  set eyeOffset(value) {this.eye = value; for (const part of this.parts) if (part) part.eyeOffset = value;}
  get show() {return this.shown;}
  set show(value) {this.shown = Boolean(value); this.reveal();}
  get position() {return this.position_;}
  set position(value) {this.position_ = value; for (const part of this.parts) if (part) part.position = value;}
  get pixelOffset() {return this.offset;}
  set pixelOffset(value) {this.offset = value; this.place();}
  // The alpha of a label's fill is how the scene fades a name in; its colour is the plate's own.
  get fillColor() {return this.collection.C.Color.WHITE.withAlpha(this.alpha);}
  set fillColor(value) {
    const alpha = value?.alpha ?? 1;
    if (alpha === this.alpha) return;
    this.alpha = alpha; this.tint();
  }
  get backgroundColor() {return undefined;}
  set backgroundColor(_value) {}
  get font() {return NAME_FONT;}
  set font(_value) {}
  get disableDepthTestDistance() {return this.depth;}
  set disableDepthTestDistance(value) {
    if (value === this.depth) return;
    this.depth = value; for (const part of this.parts) if (part) part.disableDepthTestDistance = value;
  }
  release() {
    for (const part of this.parts) if (part) this.collection.billboards.remove(part);
    this.parts = [null, null];
    this.node?.remove(); this.node = null;
  }
}
