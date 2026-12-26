#include "aerodt/engine/contracts/ground_operations.hpp"

#include <cmath>
#include <functional>
#include <initializer_list>
#include <stdexcept>
#include <string_view>
#include <utility>

namespace aerodt::engine::contracts {
namespace {

constexpr double kToleranceM = 1e-7;

[[noreturn]] void Refuse(std::string reason) { throw std::invalid_argument(std::move(reason)); }

void RequireFinite(double value, std::string_view name) {
  if (!std::isfinite(value)) Refuse(std::string(name) + " must be finite");
}
void RequirePositive(double value, std::string_view name) {
  RequireFinite(value, name);
  if (value <= 0.0) Refuse(std::string(name) + " is outside its allowed range");
}
void RequireNonNegative(double value, std::string_view name) {
  RequireFinite(value, name);
  if (value < 0.0) Refuse(std::string(name) + " is outside its allowed range");
}
void RequireIdentifiers(std::initializer_list<std::reference_wrapper<const std::string>> identifiers, const char* complaint) {
  for (const std::string& identifier : identifiers) {
    if (identifier.empty()) Refuse(complaint);
  }
}
void RequireFinite(const GroundPoint& point) {
  RequireFinite(point.north_m, "coordinate");
  RequireFinite(point.east_m, "coordinate");
}

}  // namespace

void ValidatePath(std::span<const GroundPoint> path) {
  for (const GroundPoint& point : path) RequireFinite(point);
  if (path.empty()) Refuse("a ground route needs at least one point");
}

void GroundObservation::Validate() const {
  RequireIdentifiers({aircraft_id, vertiport_id}, "aircraft and vertiport identifiers are required");
  RequireFinite(point_m);
  RequirePositive(radius_m, "radius_m");
  if (!sweep) return;
  RequireNonNegative(sweep_start_m, "sweep_start_m");
  RequireNonNegative(sweep_end_m, "sweep_end_m");
  if (sweep_end_m < sweep_start_m) Refuse("ground sweep cannot run backwards");
}

void GroundRequest::Validate() const {
  RequireIdentifiers({aircraft_id, flight_id, vertiport_id, route_id},
                     "aircraft, flight, vertiport and route identifiers are required");
  if (!route) Refuse("a ground route needs at least one point");
  RequireNonNegative(distance_m, "distance_m");
  RequireNonNegative(speed_mps, "speed_mps");
  RequireNonNegative(max_speed_mps, "max_speed_mps");
  RequirePositive(radius_m, "radius_m");
  RequireFinite(requested_s, "requested_s");
}

bool GroundRouteProposal::Clear() const { return blocked_by.empty() && clear_distance_m >= distance_m - kToleranceM; }

void GroundRouteProposal::Validate() const {
  RequireIdentifiers({vertiport_id, route_id, start_id, goal_id}, "vertiport, route and endpoint identifiers are required");
  if (node_ids.size() < 2 || node_ids.front() != start_id || node_ids.back() != goal_id) {
    Refuse("ground proposal nodes must join the named endpoints");
  }
  ValidatePath(path_m);
  if (path_m.size() != node_ids.size()) Refuse("ground proposal nodes and points must have equal length");
  RequireNonNegative(distance_m, "distance_m");
  RequireNonNegative(clear_distance_m, "clear_distance_m");
  if (clear_distance_m > distance_m + kToleranceM) Refuse("clear_distance_m cannot exceed the route distance");
  if (rank < 1) Refuse("ground proposal rank must be a positive integer");
}

}  // namespace aerodt::engine::contracts
