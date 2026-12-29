// The crew of the stands in the flight room, by the layer that draws them on the operations map: they wait in their
// places before the lounges, and who has something to do about an aircraft walks as the flight tells it (gate_crew.py).
import {ScenarioPassengerLayer} from '/visualization/scenario_passengers.js';
import {loungeStations} from '/visualization/vertiport_layer.js';
import {handheld} from '/visualization/memory_class.js';
import {HANDHELD_FRAME} from '/visualization/performance_profile.js';

export class DeckCrew {
  // `decks` is the vertiport layer of the picture they stand in.
  constructor(C, scene, decks) {
    this.decks = decks; this.clock = {time: 0, epoch: 0}; this.away = new Map();
    this.request = new AbortController();
    this.layer = new ScenarioPassengerLayer(C, scene, {roles: ['crew', 'staff'], assets: id => this.assets?.get(id) ?? null,
      deckTop: id => decks.deckTop(id), displayAnchor: () => this.clock,
      ...(handheld() ? {budget: HANDHELD_FRAME.people, visible_m: HANDHELD_FRAME.deckLife} : {})});
  }

  // Called again when a deck was drawn anew.
  show() {
    this.assets ??= new Map();
    this.loading ??= fetch('/api/visual-assets', {signal: this.request.signal}).then(r => r.json()).then(({assets}) => {
      for (const item of assets) this.assets.set(item.asset_id, item);
    }).catch(error => {if (!this.request.signal.aborted) console.warn('deck crew assets', error);});
    this.layer.setWatchStations(loungeStations(this.decks.records.values()));
    this.layer.setShown(true);
  }

  // The time of the flight as drawn.
  at(seconds) {this.clock.time = seconds;}

  // Who is out from this second of the flight on.
  tell(rows, seconds) {this.layer.tell(rows, seconds);}

  // The hand who works the stair of a boarding is drawn with its passengers (passenger_boarding.js).
  atStair(owner, vertiport, gate) {
    const place = vertiport ? `stair:${vertiport}:${gate}` : undefined;
    if (this.away.get(owner) === place) return;
    if (place) this.away.set(owner, place); else this.away.delete(owner);
    this.layer.away = new Set(this.away.values());
  }

  // Who has the charging cable of the flown aircraft in hand, as cableHandling (scenario_passengers.js).
  cable() {return this.layer.chargingCrew.get('gate') ?? null;}

  update() {if (this.layer.shown) this.layer.update();}

  destroy() {this.request.abort(); this.layer.destroy();}
}
