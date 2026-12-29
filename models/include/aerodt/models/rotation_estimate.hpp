#pragma once

// Fast pre-dispatch estimates from native phases, never a flight clearance: how long one leg takes and what it costs the
// battery, before anything is booked for it.
//
// docs/adr/20261229_route_criteria.md has the flown days it was fitted to and what it leaves. No access to past flights, terrain,
// live aircraft or files during search.

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/schedule_planning.hpp"

namespace aerodt::models {

inline constexpr std::string_view kRotationCalibration = "native_curves_20261229";

// Every flight is planned with a wait of this length over its deck: 93 of 100 flights of a full day come down within it,
// whatever they waited for and whatever the estimate leaves.
inline constexpr double kWaitAllowanceS = 100.0;
// Its pack holds a longer one, on the rotors: 99 of 100 flights that leave with no more than they are asked for come down with
// the landing reserve untouched.
inline constexpr double kWaitInPackS = 180.0;

// ------------------------------------------------------------------------------------------------- the way over the network

using WaypointPlaces = std::unordered_map<std::string, foundation::geodesy::Geodetic>;  // by node

// What a way through the network costs by its form. The lengths are those of the curves it is flown on.
struct RouteShape {
  double climb_km{};    // from the takeoff pad until the aircraft is on its wing
  double cruise_km{};
  double descent_km{};  // from where the rotors begin to turn up again to the landing pad
  int corners{};        // too sharp for the pilot and without room for a curve
  int tight_places{};   // the others that are outside the criteria of a route (route_criteria.hpp)
};
// Nothing for a way of less than two links, or over a node nobody has placed.
[[nodiscard]] std::optional<RouteShape> ShapeOf(std::span<const std::string> path, const WaypointPlaces& places);

// ------------------------------------------------------------------------------------------------- one leg

// A way to fly from one deck to another as a request offers it, with what its operation asks for.
struct RotationOption : LegOption {
  bool whole_takeoff_s{};  // the takeoff takes a whole number of seconds and is written as one
  bool whole_landing_s{};
  StoredField<double> turnaround_s{"turnaround_s"};
  bool surveyed{};  // its takeoff and landing are as high as the roofs around the pads ask for
  std::optional<double> route_distance_m;
  double taxi_out_mps{4.0};
  double taxi_in_mps{4.0};
  // Seconds behind the flight before, for an operation with separations of its own.
  double crossing_gap_s{};
  double terminal_gap_s{};
  double cruise_gap_s{};
  double meter_gap_s{};  // between two landings at `meter_id`, a pad's node or a whole vertiport; 0: not metered
  std::string meter_id;
};

// What a leg takes from the pack with every seat taken.
struct LegEnergy {
  double kwh{};
  std::optional<double> fixed_kwh;  // the part of it that no load changes; nothing where the estimate does not tell them apart
  double contingency_pct{};         // kept beside the landing reserve
};

struct PricedOption : RotationOption {
  LegEnergy energy;
  double required_pct{};  // the state of charge to leave with, every seat taken
};

// Who flies it: a cabin, its pack and the model that moves the airframe (AamModel::flight_model; empty when nobody chose one).
struct FlownCabin {
  std::int64_t seats{};
  std::shared_ptr<const EnergyProfile> pack;  // EnergyTable::ForSeats(seats)
  std::string flight_model;
};

// The option with the times and the energy to expect. Respects longer authored times, which hold the wait over the deck too.
[[nodiscard]] PricedOption PriceOption(const RotationOption& option, const std::optional<RouteShape>& shape,
                                       const FlownCabin& cabin);

// The energy in the air with this many people on board, as a share of what a full cabin takes: the exponent of the passenger
// mass is that of the scenario's representative draw. Only the airborne component is load sensitive. A tenth of it is work
// that no load changes.
[[nodiscard]] double LoadFactor(const EnergyProfile& pack, std::int64_t seats, std::int64_t passengers);

struct LoadedCost {
  double required_pct{};  // the state of charge to leave with
  double kwh{};
};
[[nodiscard]] LoadedCost LoadedCostOf(const LegEnergy& leg, const EnergyProfile& pack, std::int64_t seats,
                                      std::int64_t passengers);

// From off-block to in-block.
[[nodiscard]] double BlockSeconds(const LegOption& leg);

}  // namespace aerodt::models
