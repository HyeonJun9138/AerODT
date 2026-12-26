#pragma once

// What passes between the engine and the ground control of a vertiport: who stands or rolls where, who wants to go on
// along which taxi route, which routes the port offers, and how far each aircraft may roll.
//
// Points are north and east in metres in the port's own frame. Distances along a route are metres of its arc length.

#include <memory>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/geodesy/ground_point.hpp"

namespace aerodt::models {
class RouteGeometry;  // models/ground_routes.hpp. These records only pass routes on, they never look into one.
}

namespace aerodt::engine::contracts {

using foundation::geodesy::GroundPoint;

// The same type as models::RouteGeometryPtr. Make a route once and hand the same object on: the ground control knows a
// pair of routes again by the two objects.
using SharedRoute = std::shared_ptr<const models::RouteGeometry>;

// Somebody on a deck or low above it, as seen in this tick. An obstacle, whatever it is doing there.
struct GroundObservation {
  std::string aircraft_id;
  std::string vertiport_id;
  GroundPoint point_m;
  double radius_m{7.0};
  // A crossing already entered by auxiliary equipment, clipped to the part that is not cleared yet. Null for an aircraft.
  SharedRoute sweep;
  double sweep_start_m{};
  double sweep_end_m{};

  // Throws std::invalid_argument when the record says something impossible.
  void Validate() const;

  // Two crossings are equal when they are the same object.
  friend bool operator==(const GroundObservation&, const GroundObservation&) = default;
};

// An aircraft on its taxi route that asks how far it may go.
struct GroundRequest {
  std::string aircraft_id;
  std::string flight_id;
  std::string vertiport_id;
  std::string route_id;  // the taxi job; the answer carries the same text
  SharedRoute route;
  double distance_m{};     // how far along the route it is now
  double speed_mps{};      // now
  double max_speed_mps{};  // 0 while it is not ready to roll: it then keeps its place and nothing more
  double radius_m{};
  double requested_s{};  // since when it asks, for first come, first served
  bool arrival{};

  void Validate() const;
};

// One taxi alternative the port offers for the traffic manager to compare. What blocks it is an observation; whether the
// aircraft may move is said by a MovementAuthority alone.
struct GroundRouteProposal {
  std::string vertiport_id;
  std::string route_id;
  std::string start_id;
  std::string goal_id;
  std::vector<std::string> node_ids;
  std::vector<GroundPoint> path_m;  // one for each node, also where two nodes lie on the same spot
  double distance_m{};
  int rank{};                           // 1 is the shortest
  double clear_distance_m{};            // how far it is free now
  std::vector<std::string> blocked_by;  // who is in the way there, sorted, nobody twice

  [[nodiscard]] bool Clear() const;
  void Validate() const;
};

// How far an aircraft may roll until the next answer. A stop point is not a permission to be there at once.
struct MovementAuthority {
  double stop_distance_m{};  // along the route of the request, not along its speed profile
  double speed_limit_mps{};
  std::string reason;                   // for the user; empty when nobody is in the way
  std::vector<std::string> blocked_by;  // sorted, nobody twice
  std::string route_id;                 // of the request it answers

  friend bool operator==(const MovementAuthority&, const MovementAuthority&) = default;
};

// Whoever makes a taxi route out of points asks this first. Throws std::invalid_argument for a path without points or
// with one that is not finite.
void ValidatePath(std::span<const GroundPoint> path);

}  // namespace aerodt::engine::contracts
