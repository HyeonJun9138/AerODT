#pragma once

// Which satellites are over the area on screen.
//
// A satellite is worth carrying when it is above the horizon from somewhere the operator is looking at,
// which is a property of the object and the ground, not of the camera: it does not flicker with a pan and it
// can be decided from a latitude and longitude box alone. The angle to the horizon grows with height, so a
// low orbit is kept only while it is nearly overhead, and a geostationary one is kept across a third of the
// globe, which is exactly where each can be seen from.
//
// Pure geometry: no propagation, no state, no display.

namespace aerodt::engine::live_twin::satellite {

// What the display shows of the world, degrees.
struct ViewBox {
  double latitude_min_deg{};
  double latitude_max_deg{};
  double longitude_min_deg{};
  double longitude_max_deg{};
};

// How far from its sub-point a satellite at this height is still above the horizon, as a great-circle angle.
// Zero at or below the surface, and for a height that is not a number.
[[nodiscard]] double HorizonAngleDeg(double altitude_m);

// Great-circle angle from a point to the nearest corner or edge of a view; 180 for a point that is not finite.
//
// The nearest point is taken by clamping latitude and longitude separately, which at high latitude can name a
// point slightly farther than the true nearest one on the box. The overstatement is under a degree where it
// happens at all, so callers add a margin rather than solving the exact geodesic.
[[nodiscard]] double SeparationDeg(const ViewBox& view, double latitude_deg, double longitude_deg);

// Whether an object can be seen from the view, allowing a margin.
//
// The margin is what makes a periodic sweep safe: it holds objects that are about to rise, so one is already in
// hand before it is needed. A sub-point travels about 0.065 degrees a second in low orbit, so a degree covers
// some fifteen seconds of approach.
[[nodiscard]] bool OverView(const ViewBox& view, double latitude_deg, double longitude_deg, double altitude_m,
                            double margin_deg = 0.0);

}  // namespace aerodt::engine::live_twin::satellite
