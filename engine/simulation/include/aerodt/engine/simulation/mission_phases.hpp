#pragma once

// One flight's task sequence as geometry and time.
//
// A Phase is one stretch of a flight (taxi, climb, cruise, hold, landing ...) with its path in absolute metres and its
// duration; a Route is the ordered phases between two stands. Both are built once and then shared by everything that
// flies them: aircraft, caches, pilots and the traffic manager hold the same object and compare it by identity. Nobody
// changes one that others can see; whoever needs another route copies the phases, changes the copy and publishes it.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/route_key.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::Geodetic;
using models::FlightStage;

// How well the roofs under a stretch are known, and how far it was lifted over them.
struct BuildingClearance {
  std::int64_t samples{};
  std::int64_t covered_samples{};
  std::int64_t terrain_fallback_samples{};
  double clearance_m{};
  double maximum_raise_m{};
};

// What the plan, the traffic manager and the ground control wrote onto a phase. Most phases have a few of these.
struct PhaseDetail {
  // From the plan.
  std::shared_ptr<const models::GroundMotionProfile> ground_motion;  // how a taxi path is driven
  std::optional<std::string> segment;                                // the letter of the corridor section
  std::optional<double> right_offset_m;                              // how far right of the centreline it is flown
  std::optional<double> right_room_m;                                // and how much further right there is room to give way
  std::vector<Geodetic> lane_merge;  // on a descent: where it leaves its lane, and what follows before the pad
  std::optional<std::vector<std::string>> supplied_waypoints;
  std::optional<std::vector<std::string>> taxi_nodes;
  std::optional<std::pair<double, double>> tilt_deg;  // where the rotors point at both ends
  std::shared_ptr<BuildingClearance> building_clearance;
  // From the ground route the vertiport proposed.
  std::optional<std::vector<Geodetic>> taxi_waypoints;  // its centreline; heights are not kept
  std::optional<std::string> vertiport_route_id;
  std::optional<std::int64_t> vertiport_route_rank;
  // From the traffic manager, on a descent that passes a waiting bay.
  std::optional<Geodetic> psu_rejoin;          // where the way out of the bay meets the approach
  std::optional<Geodetic> psu_original_entry;  // where the descent began before the bay was put in
  std::optional<Geodetic> psu_inbound;         // the last place before the entry, for the direction it comes from
  std::optional<bool> psu_direct;              // from the bay straight to the approach, past the entry
  std::optional<std::int64_t> psu_bay_leg;     // the leg of the descent that ends in the bay
  // From the rehearsal without pilots.
  std::optional<double> hold_seconds;
  std::optional<std::int64_t> sequence;
  // Anything else, for display.
  foundation::records::Json::Record others;
};

// A place on a phase. A stretch that covers no ground (vertical, hovering) has no heading of its own.
struct PhasePose {
  Geodetic place;
  std::optional<double> heading_deg;
};

class Phase {
 public:
  Phase(std::string_view stage_name, std::string label, std::vector<Geodetic> points, double duration_s, double speed_mps = 0.0,
        PhaseDetail detail = {});

  // Where the aircraft is this long into the phase. A taxi path has its own clock.
  [[nodiscard]] PhasePose At(double elapsed_s) const;
  [[nodiscard]] PhasePose AtFraction(double fraction, double elapsed_s = 0.0) const;

  FlightStage stage;
  std::string stage_name;  // the text of `stage`; tests also use names the list does not have
  std::string label;
  std::vector<Geodetic> points;
  std::vector<double> marks;  // metres flown at each point
  double distance_m;
  double duration_s;
  double speed_mps;
  PhaseDetail detail;
};

// Taxiing, charging or parked, the opposite of Aircraft::IsAirborne. models::OnGround counts boarding and alighting too, the day
// engine never did.
[[nodiscard]] inline bool IsGroundPhase(FlightStage stage) {
  return stage == FlightStage::kGateOut || stage == FlightStage::kGateIn || stage == FlightStage::kCharge ||
         stage == FlightStage::kParked;
}

using PhaseList = std::vector<std::shared_ptr<const Phase>>;

// One end of a route: the stand and the pad the plan chose, and what a screen shows of the vertiport.
struct RouteEnd {
  std::optional<std::string> fato;
  std::optional<std::string> gate;
  foundation::records::Json::Record others;
};

// The walk to or from the aircraft as the plan drew it: a record for the map, of which the day reads the duration.
struct PassengerWalk {
  double duration_s{};
  foundation::records::Json record;
};

// How close to the corridor's end, walking the route, counts as "near the queue entry": the pilot asks PSU for a sequence
// from here at the latest.
inline constexpr double kQueueEntryNearM = 1500.0;

class Route {
 public:
  Route(RouteKey key, PhaseList phases, std::shared_ptr<const RouteEnd> arrival, std::shared_ptr<const RouteEnd> departure,
        std::optional<std::string> flight_model = std::nullopt);

  // Seconds into the flight, counting the phases already flown. A hold is inserted into the route as it is granted, so
  // this counts the wait as part of the flight, which is what it is.
  [[nodiscard]] double ElapsedAt(std::int64_t index, double elapsed_s) const;
  // How far through the flight, 0 at the stand and 1 on the far stand.
  [[nodiscard]] double ShareAt(std::int64_t index, double elapsed_s) const;
  // Seconds from here to the wheels being on the pad.
  [[nodiscard]] double RemainingToTouchdown(std::int64_t index, double elapsed_s) const;

  RouteKey key;
  PhaseList phases;
  std::shared_ptr<const RouteEnd> arrival;
  std::shared_ptr<const RouteEnd> departure;
  std::optional<std::string> flight_model;
  // The corridor the aircraft would leave to hold: the last airborne phase before the vertical landing.
  std::optional<std::size_t> descent_index;
  std::optional<std::size_t> landing_index;
  double distance_m;
  double duration_s;
  bool direct{false};  // a corridor made up because nothing joined the decks
  std::shared_ptr<const PassengerWalk> boarding;
  std::shared_ptr<const PassengerWalk> alighting;
};

}  // namespace aerodt::engine::simulation
