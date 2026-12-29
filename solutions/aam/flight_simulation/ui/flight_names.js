// The name plates of the flight room are the map's (entity_nameplates.js): of the pilot's own aircraft, seen from
// outside, and of the other pilots' (peer_aircraft.js). They stand behind what hides the aircraft, speak the page's
// language, and are laid over the picture at the screen's own sharpness on a phone, as those of the map are.
import {NameplateCollection} from '/visualization/entity_nameplates.js';
import {handheld} from '/visualization/memory_class.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';

// How far over the aircraft's origin its plate stands: clear of the tail and the rotors.
export const plateRise = span => (span ?? 8) * .32 + 1.2;

export function plateLayer(view, document = globalThis.document) {
  const plates = new NameplateCollection(view.C, {scene: view.map.scene, document,
    overlay: handheld() ? view.map.container ?? null : null});
  plates.setStatusWords(interiorText);
  view.map.scene.primitives.add(plates.billboards);
  return plates;
}
export function dropPlates(view, plates) {
  plates.destroy();
  if (!view.map.scene.isDestroyed?.()) view.map.scene.primitives.remove(plates.billboards);
}
export const plateOptions = (C, id, text) => ({id, text, show: false, pixelOffset: new C.Cartesian2(0, -6), disableDepthTestDistance: 0});

// The pilot's own: `text()` is what it says now. None in the seat, where the aircraft is not seen.
export class OwnName {
  constructor(view, text, {document} = {}) {
    Object.assign(this, {view, text});
    this.plates = plateLayer(view, document);
    this.plate = this.plates.add(plateOptions(view.C, 'own-aircraft', ''));
  }
  // Each frame, once the aircraft is placed.
  follow() {
    const {view, plate} = this, {C, frame} = view, at = view.dronePosition;
    const text = view.view === 'pilot' || !at ? '' : this.text();
    plate.show = Boolean(text);
    if (!text) return;
    if (plate.text !== text) plate.text = text;
    const rise = plateRise(view.model?.span_m), up = this.up ??= new C.Cartesian3();
    C.Cartesian3.fromElements(at.x + frame[8] * rise, at.y + frame[9] * rise, at.z + frame[10] * rise, up);
    plate.position = up;
  }
  destroy() {dropPlates(this.view, this.plates);}
}
