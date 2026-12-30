// The light, the spray, the downwash and the pilot of the aircraft flown here, drawn by the operations map's own parts
// (airframe_lighting.js, rotor_spray.js, rotor_wash.js, cabin_passengers.js), so an aircraft is the same in both.
import {rotorNodes} from '/visualization/rotor_disks.js';
import {diskWash, drawnWash, windNed} from '/visualization/rotor_wash.js';
import {showCabin} from '/visualization/cabin_passengers.js';
import {handheld} from '/visualization/memory_class.js';

export class OwnAircraftEffects {
  constructor(view) {
    this.view = view;
    // The lamp pass reads the nose off a model's first column. This room's entity is turned onto its mount, so it is given
    // the flight's own frame (pilotMatrix) with the drawn model's state.
    const drawn = {
      get modelMatrix() {return view.pilotMatrix;},
      get scale() {return view.droneModel().scale;},
      get ready() {return Boolean(view.pilotMatrix && view.droneModel()?.ready);},
      get show() {return view.droneModel()?.show !== false;},
      get customShader() {return view.droneModel()?.customShader;},
      get sceneGraph() {return view.droneModel()?.sceneGraph;},
      get boundingSphere() {return view.droneModel()?.boundingSphere;},
      getNode: name => view.droneModel()?.getNode(name),
      isDestroyed: () => !view.droneModel(),
    };
    this.rig = {model: drawn, get gear() {return view.gear;}, get gearSpec() {return view.gearSpec;}, rotors: null};
  }

  // The rotors of the aircraft in the way the map's rig names them.
  get rotors() {
    const {view} = this, {model, sweepSpec} = view, nodes = model?.aam_rotors?.nodes ?? sweepSpec;
    if (this.nodes !== nodes) {
      this.nodes = nodes;
      this.rig.rotors = nodes?.length ? {spinning: nodes, get angle() {return view.propellers?.angle;}} : null;
    }
    return this.rig.rotors;
  }

  // Before a picture is drawn, for the eye that draws it: the lamps' glow and pool, the beam in the rain, the spray off the deck.
  light(air, index, now) {
    const {view} = this, shown = air.shown ?? air.parameters, wx = shown?.precipitation, model = view.droneModel();
    // The aircraft's own camera does not see the aircraft: nothing of it glows there.
    const rig = model && view.pilotMatrix && !(index === 0 && view.view === 'fpv') ? this.rig : null;
    if (index === 0 && view.gear?.model === model) view.gear?.lamps?.animate?.(now);
    const wet = air.active && (wx?.rain || wx?.snow);
    air.airframeLamps?.update(air.active ? rig : null, air.scene.camera, air.active ? shown?.tones?.daylight ?? 1 : 1, now, wx);
    // What the rotors blow off a dry deck reads the same rig (rotor_dust.js).
    air.lampFocus = air.active && this.rotors ? rig : null;
    air.precipitation?.follow?.(wet && rig && this.rotors ? rig : null, view.vertiports?.layers[index]?.pilotDetail?.ready, air.airframeLamps);
  }

  // The air under the rotors. KP-2A at Jamsil reports its drives; another aircraft is read as the map reads it,
  // and like there not on a phone, whose frame has no room for the lines (globe.js).
  downwash(state, wind, shown) {
    const {view} = this, {C, wash} = view, model = shown && (view.vdt || (view.model.aam_practice && !(this.small ??= handheld()))) ? view.droneModel() : null;
    if (!wash) return;
    let disks = null, lift = view.aircraftLift ?? 0;
    if (view.vdt && shown) disks = Array.from({length: Math.min(4, state.vdt?.drives?.length ?? 0)}, (_, i) => diskWash(state, i));
    else if (model && rotorNodes(this.rotors).length) {
      const rise = view.rides ? view.riseUnder(state) : 0, f = view.frame, [east, north, up] = [0, 4, 8].map(k => ({x: f[k], y: f[k+1], z: f[k+2]}));
      lift += rise;
      const {mass_kg: mass, hover_rpm: hover, propellers} = view.model;
      disks = drawnWash(C, {model, rotors: this.rotors, record: view.model.aam_rotors, position: view.dronePosition, east, north, up,
        height: state.altitude_m + (view.model.clearance_m ?? 0) - rise, observation: state.actuator_observation,
        // A flight that reports only speeds: a rotor carries its share of the weight at the hover's speed, and with the square of it.
        carried: hover > 0 && mass > 0 ? name => {
          const rpm = state.rotors_rpm?.[propellers.findIndex(part => part.node === name)];
          return Number.isFinite(rpm) ? mass*9.80665/propellers.length*(rpm/hover)**2 : undefined;
        } : null,
        wind: windNed(wind), travel: state});
    }
    wash.update(disks, state.time_s, (n, e, z) => view.flatWorld(state.north_m+n, state.east_m+e, lift+z));
    return disks;
  }

  // The pilot sits in the cabin wherever the flight starts. At a gate its own scene seats everybody (vdt_gate_scene.js).
  seatPilot(state) {
    const {view} = this;
    if (view.gateScene || !view.gateProfile) return;
    const model = view.droneModel();
    if (!model) return;
    model.aerodtPilotView ??= () => view.view === 'pilot';
    showCabin(view.C, model, view.gateProfile, [], {seconds: state.time_s});
  }
}
