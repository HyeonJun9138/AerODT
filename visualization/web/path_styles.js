// How the path an aircraft has flown is drawn, on the map (flight_track_layer.js) and in the flight rooms
// (drone_trail.js) alike: a solid green line with a dark edge, behind the aircraft, from the beginning of the flight.
// It cannot be mistaken for a prediction's amber dashes ahead of it nor for a satellite's pale blue orbit.
export const FLOWN = Object.freeze({color: '#6fe3a8', alpha: .8, edge: .4, edge_px: 1, width: 2.5, points: 900});

export const flownMaterial = C => C.Material.fromType('PolylineOutline', {
  color: C.Color.fromCssColorString(FLOWN.color).withAlpha(FLOWN.alpha),
  outlineColor: C.Color.BLACK.withAlpha(FLOWN.edge), outlineWidth: FLOWN.edge_px,
});
