// The place the service told this pilot to wait, drawn where they can fly to it.
//
// A hold used to be a number in a panel -- "착륙 슬롯까지 4475초" -- over open
// sky. The service knows the bay it reserved and where the aircraft rejoins the
// approach from it; both are places, and a place belongs on the map.
//
// Three things are drawn, and no more: the bay, a line to it from wherever the
// aircraft is now, and the point it goes back to when the slot comes round.
// Everything is an Entity rather than a Primitive because all of it moves or
// disappears with the clearance, and a distanceDisplayCondition is deliberately
// not used -- on this Cesium build it drops dynamic geometry out of the scene.

const AMBER = [1, .82, .4];
const GREEN = [.56, .89, .78];
const samePoint = (a,b) => a===null&&b===null ||
  Array.isArray(a)&&Array.isArray(b)&&a.length===3&&a.every((value,index)=>value===b[index]);

export function assignedHoldingBay(state) {
  const order=state?.instruction;
  if (!state?.airborne || !['hold','proceed_to_bay'].includes(order?.clearance) ||
      ['returning','rejoined'].includes(order.holding_state) || !order.holding_slot ||
      !Array.isArray(order.holding_target) || order.holding_target.length!==3 ||
      !order.holding_target.every(Number.isFinite)) return null;
  return {slot:order.holding_slot,fix:order.holding_target};
}

export class HoldingBayLayer {
  constructor(C, viewer, {read, aircraft, aircraftPosition, compact=false}) {
    Object.assign(this, {C, viewer, read, aircraft, aircraftPosition, compact});
    this.entities = [];
    this.slot = null;
    this.fix = null;
    this.rejoin = null;
    this.bayPosition = null;
    this.parts = {};
    this.disposed = false;
  }

  colour(rgb, alpha = 1) {
    return new this.C.Color(rgb[0], rgb[1], rgb[2], alpha);
  }

  position(point) {
    return this.C.Cartesian3.fromDegrees(point[1], point[0], point[2]);
  }

  // Where the aircraft is this frame, or null when nothing is flying.
  here() {
    if (this.aircraftPosition) return this.aircraftPosition();
    const at = this.aircraft?.()?.position;
    if (!at || !Number.isFinite(at.latitude) || !Number.isFinite(at.longitude)) return null;
    return this.C.Cartesian3.fromDegrees(at.longitude, at.latitude, at.altitude_m ?? 0);
  }

  clear() {
    for (const entity of this.entities) this.viewer.entities.remove(entity);
    this.entities = [];
    this.slot = null;
    this.fix = null;
    this.rejoin = null;
    this.bayPosition = null;
    this.parts = {};
  }

  // `hold` is what the service is saying: {slot, fix:[lat,lon,alt], rejoin:[...]}.
  // Redrawn only when the place changes, so the scene is not rebuilt every tick.
  update() {
    if (this.disposed) return;
    const hold = this.read?.();
    const fix = hold?.fix;
    if (!hold?.slot || !Array.isArray(fix) || fix.length < 3 || !fix.every(Number.isFinite)) {
      if (this.slot !== null) this.clear();
      return;
    }
    const rejoin = Array.isArray(hold.rejoin) && hold.rejoin.length >= 3 &&
      hold.rejoin.slice(0,3).every(Number.isFinite) ? hold.rejoin : null;
    const first = hold.slot !== this.slot;
    if (!first && samePoint(this.fix,fix) && samePoint(this.rejoin,rejoin)) return;
    const C = this.C, add = options => {
      const entity = this.viewer.entities.add(options);
      this.entities.push(entity);
      return entity;
    };
    const remove = entity => {
      if (!entity) return;
      this.viewer.entities.remove(entity);
      this.entities = this.entities.filter(item => item !== entity);
    };
    if (first) {this.clear();this.slot = hold.slot;}
    this.fix = fix.slice(0,3);
    this.rejoin = rejoin?.slice(0,3) ?? null;
    this.bayPosition = this.position(fix);
    const bay = this.bayPosition;
    const name = String(hold.slot).split('/').pop();

    // A post from the ground to the bay: a point in the sky is impossible to
    // judge the height of, and impossible to find at all from above.
    if (!this.compact) {
      const ground = this.position([fix[0],fix[1],0]);
      if (first) this.parts.post=add({polyline: {positions: [ground,bay],width: 2,
        material: new C.PolylineDashMaterialProperty({color: this.colour(AMBER, .55), dashLength: 12})}});
      else this.parts.post.polyline.positions=[ground,bay];
      if (first) this.parts.footprint=add({position: ground,
        ellipse: {semiMajorAxis: 28, semiMinorAxis: 28, height: 0,
          material: this.colour(AMBER, .1), outline: true, outlineColor: this.colour(AMBER, .7)}});
      else this.parts.footprint.position=ground;
    }
    // The bay itself, named, at the height it is held at.
    if (first) this.parts.bay=add({position: bay,
      point: {pixelSize: this.compact ? 8 : 11, color: this.colour(AMBER, .95),
        outlineColor: C.Color.BLACK.withAlpha(.6), outlineWidth: 2},
      label: {text: `대기점 ${name}\n${Math.round(fix[2])} m`, font: '600 13px sans-serif',
        fillColor: this.colour(AMBER), outlineColor: C.Color.BLACK, outlineWidth: 3,
        style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -22),
        verticalOrigin: C.VerticalOrigin.BOTTOM}});
    else {this.parts.bay.position=bay;this.parts.bay.label.text=`대기점 ${name}\n${Math.round(fix[2])} m`;}

    // The way there from wherever the aircraft is now, redrawn each frame.
    if (first) this.parts.lead=add({polyline: {width: 2, material: this.colour(AMBER, .8),
      positions: new C.CallbackProperty(() => {
        const from = this.here();
        return from ? [from, this.bayPosition] : [];
      }, false)}});

    if (rejoin) {
      // And where it goes when the slot comes round, so the wait has an exit
      // on screen rather than only in the text.
      const point = this.position(rejoin);
      if (this.parts.rejoinPoint) this.parts.rejoinPoint.position=point;
      else this.parts.rejoinPoint=add({position: point,
        point: {pixelSize: 8, color: this.colour(GREEN, .9),outlineColor: C.Color.BLACK.withAlpha(.6), outlineWidth: 2},
        label: {text: '접근 재개', font: '600 12px sans-serif', fillColor: this.colour(GREEN),
          outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new C.Cartesian2(0, -18), verticalOrigin: C.VerticalOrigin.BOTTOM}});
      if (this.parts.rejoinLine) this.parts.rejoinLine.polyline.positions=[bay,point];
      else this.parts.rejoinLine=add({polyline: {positions: [bay,point],width: 2,
        material: new C.PolylineDashMaterialProperty({color: this.colour(GREEN, .6), dashLength: 10})}});
    } else if(this.parts.rejoinPoint) {
      remove(this.parts.rejoinPoint);remove(this.parts.rejoinLine);
      this.parts.rejoinPoint=null;this.parts.rejoinLine=null;
    }
    this.viewer.scene?.requestRender?.();
  }

  destroy() {
    this.clear();
    this.disposed = true;
  }
}
