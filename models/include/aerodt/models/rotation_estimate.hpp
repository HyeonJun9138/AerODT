#pragma once

// Fast pre-dispatch estimates from native phases, never a flight clearance: how long one leg takes and what it costs the
// battery, before anything is booked for it.
//
// See ADR 20261217_resource_timetable for calibration and held-out errors. No access to past flights, terrain, live aircraft
// or files during search.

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

struct VertiportLayout;  // vertiport_layout.hpp

inline constexpr std::string_view kRotationCalibration = "native_terminal_20261217";

// ------------------------------------------------------------------------------------------------- the way over the network

using WaypointPlaces = std::unordered_map<std::string, foundation::geodesy::Geodetic>;  // by node

// What a way through the network costs by its form.
struct RouteShape {
  double outbound_km{};  // the first link, from the pad to the network
  double inbound_km{};   // the last one, back to a pad
  double middle_km{};    // everything between them
  double links{};        // how many links that is; one shorter than a kilometre counts as that part of one
  double quarter_turns{};
};
// Nothing for a way of less than two links, or over a node nobody has placed.
[[nodiscard]] std::optional<RouteShape> ShapeOf(std::span<const std::string> path, const WaypointPlaces& places);

// How long the vertical part of a terminal takes, and the turn on to the first link or off the last one.
struct TerminalTimes {
  struct Phase {
    std::int64_t vertical_s;
    std::int64_t intercept_s;
  };
  Phase departure{80, 125};  // pooled over all sites
  Phase arrival{120, 215};
};
// Medians of the decks they were measured at. A changed site uses the pooled fit.
[[nodiscard]] TerminalTimes TerminalTimesOf(const VertiportLayout& deck);

// ------------------------------------------------------------------------------------------------- one leg

// A way to fly from one deck to another as a request offers it, with what its operation asks for.
struct RotationOption : LegOption {
  bool whole_takeoff_s{};  // the takeoff takes a whole number of seconds and is written as one
  bool whole_landing_s{};
  StoredField<double> turnaround_s{"turnaround_s"};
  bool surveyed{};  // its terminals were checked against heights and obstacles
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

// The option with the times and the energy to expect. Respects longer authored times; never adds the old native allowance
// twice.
[[nodiscard]] PricedOption PriceOption(const RotationOption& option, const std::optional<RouteShape>& shape,
                                       const TerminalTimes& origin, const TerminalTimes& destination, const FlownCabin& cabin);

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
