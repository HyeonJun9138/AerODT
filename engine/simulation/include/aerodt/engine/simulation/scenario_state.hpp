#pragma once

// The records of a flying day: the aircraft and everything that hangs on it.
//
// Nothing here decides anything. A member that somebody else may hold as well is a std::shared_ptr, null for None, and an
// assignment puts a new object in its place, never a new value into the old object. The members stand in the order in which
// the names are written into the log and to the screens. docs/architecture/day_engine.md section 3 has the rules and says who
// holds what.

#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/ground_operations.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/route_key.hpp"
#include "aerodt/engine/simulation/simulation_uam_energy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/ground_routes.hpp"

namespace aerodt::engine::simulation {

class SkidTransfer;  // skid_transport.hpp

using foundation::records::Json;
template <typename Value, typename Key = std::string>
using Table = foundation::records::OrderedMap<Key, std::shared_ptr<Value>>;

// Null is told as an error and does not end the program (part_ptr.hpp).
using foundation::records::PartPtr;
using RoutePtr = PartPtr<const Route>;
using PhasePtr = std::shared_ptr<const Phase>;
// A row of the plan, or the copy that is flown, with the stands and pads it got. The day asks which of the two it is.
using FlightPtr = PartPtr<models::FlightRow>;
// A line of the log: written once, in the order in which its names are given, and never changed.
using LogLine = std::shared_ptr<const Json>;

// What the ground controller is shown. Null means that the caller had no picture and one has to be taken; an empty one is a
// picture.
using Observations = std::vector<contracts::GroundObservation>;
using ObservationsPtr = std::shared_ptr<const Observations>;

// ---- an aircraft that waits in the air ---------------------------------------------------------

// A place in the rings around a port.
struct HoldSlot {
  std::int64_t bearing{};  // index into the clear bearings
  std::int64_t tier{};     // height
  std::int64_t ring{};     // distance
  friend bool operator==(const HoldSlot&, const HoldSlot&) = default;
};
// Nothing: it stopped where it was. A text: a bay of the PSU. Three numbers: a place in the rings.
using HoldPlace = std::variant<std::monostate, HoldSlot, std::string>;

// The same object hangs on the aircraft and in the table of its port, where the other arrivals read it.
struct Hold {
  std::optional<Geodetic> fix;  // missing in a rehearsal without pilots
  HoldPlace slot;               // always written, null for nothing
  double entered_s{};
  std::optional<double> separation_checked_s;
  bool separation{};  // it moved aside for somebody; this name and the next two are written only when they are true
  bool psu_queue{};
  bool manual{};
  bool stands_back{};  // on its way, for somebody who crosses it; it goes on from there
  std::optional<Geodetic> rejoin;
  std::optional<double> seconds;         // rehearsal: the wait it is drawn for, and with it `sequence`, which may be null
  std::optional<std::int64_t> sequence;

  [[nodiscard]] Json ToRecord() const;
};
// By port, then by aircraft in the order of arrival.
using PortHolds = Table<Hold>;

// ---- an aircraft on the ground -----------------------------------------------------------------

struct Unloading {
  double from_s{};
  double duration_s{};  // rounded to 0.1
  std::int64_t count{};
  std::string flight_id;
  std::string vertiport;
  std::string stand;
  PartPtr<const PassengerWalk> schedule;  // the walk off of its route; null is written as null
};

// The stretch of its path the controller gave it, in metres from the start.
struct TaxiGrant {
  double from_m{};
  double to_m{};
  friend bool operator==(const TaxiGrant&, const TaxiGrant&) = default;
};

// One way between stand and pad. That an aircraft has one means that it taxies; `carrier_gate` marks one that is carried.
struct GroundJob {
  std::string route_id;
  double distance_m{};
  std::vector<models::GroundPoint> path_m;  // set with SetPath
  double length_m{};
  double ready_s{};
  double end_s{};
  double wait_s{};
  double requested_s{};
  std::string vertiport;
  std::optional<contracts::MovementAuthority> authority;  // null is written as null
  std::optional<std::string> carrier_gate;                 // from here on names that are missing until they are set
  std::optional<double> carrier_wait_s;
  std::optional<double> boarding_s;
  bool taxi_asked{};                    // the controller was asked for it: from then on `taxi_grant` is written, also as null
  std::optional<TaxiGrant> taxi_grant;  // nothing while it may not move
  // By the gate of the robot. No table: nobody has looked. A null entry: that robot has no way.
  PartPtr<Table<SkidTransfer>> candidates;
  std::optional<std::string> equipment;
  PartPtr<SkidTransfer> carrier;
  std::optional<double> carrier_assigned_s;

  void SetPath(std::vector<models::GroundPoint> path);
  // The geometry of `path_m`, made once: the controller compares routes, and finding one again by its points costs more.
  [[nodiscard]] const models::RouteGeometryPtr& Geometry() const { return geometry_; }

 private:
  models::RouteGeometryPtr geometry_;
};

// ---- what an aircraft was told -----------------------------------------------------------------

// Nothing said: every member empty. A new object with every decision, because the old one is compared with the new one.
struct Instruction {
  std::optional<std::string> action;  // the pilots' command: action to traffic_order
  std::optional<double> right_m;
  std::optional<double> speed_factor;
  std::optional<std::string> traffic_id;
  std::optional<double> cpa_s;
  std::optional<double> miss_m;
  std::optional<double> observed_s;
  std::optional<std::string> reason;
  PartPtr<const contracts::TrafficOrder> traffic_order;
  PartPtr<const contracts::ArrivalReadback> arrival_readback;
  std::optional<std::vector<std::string>> blocked_by;  // from here on the engine's own words on the ground
  std::optional<std::vector<std::string>> merge_traffic;
  std::optional<double> entry_s;
  std::optional<double> ready_s;
  std::optional<double> soc_pct;
  std::optional<double> required_soc_pct;
  std::optional<std::string> charge_state;
  std::optional<double> stop_distance_m;
  std::optional<double> distance_m;
  std::optional<double> wait_seconds;
  std::optional<std::string> route_id;
  std::optional<double> updated_s;
  std::optional<std::string> clearance;  // and in the queue
  std::optional<std::string> clearance_reason;  // written, also as null, whenever `clearance` is
  std::optional<std::string> holding_slot;
  std::optional<Geodetic> holding_target;
  std::optional<std::string> holding_state;
  Json::Record others;

  [[nodiscard]] static std::shared_ptr<Instruction> Of(const contracts::PilotInstruction& answer);
  [[nodiscard]] Json ToRecord() const;  // only what has been said, in the order of the members
  [[nodiscard]] bool Yields() const { return action == "yield" || action == "wait_clear"; }
  [[nodiscard]] bool WaitsOnGround() const { return action == "ground_wait"; }
};

// ---- an aircraft flown by hand -----------------------------------------------------------------

// How far it has come along its planned route. It never goes back.
struct RouteProgress {
  RouteKey route_key;
  std::int64_t phase_index{};
  std::int64_t segment_index{};
  double fraction{};
};

// What the engine itself asks about the leg somebody flies by hand. Everything else about it belongs to manual_takeover.
class HandFlownLeg {
 public:
  HandFlownLeg() = default;
  HandFlownLeg& operator=(const HandFlownLeg&) = delete;
  virtual ~HandFlownLeg() = default;
  [[nodiscard]] virtual bool Departed() const = 0;
  [[nodiscard]] virtual std::optional<RouteProgress> Progress() const = 0;
  virtual void SetProgress(const RouteProgress& progress) = 0;

 protected:
  HandFlownLeg(const HandFlownLeg&) = default;  // for a copy of the whole leg
};

// ---- the aircraft ------------------------------------------------------------------------------

struct TrailPoint {
  double time_s{};  // rounded to 0.1
  double latitude{};
  double longitude{};
  double altitude{};
};

// One airframe through the day. Made once, when the day is set out, and never replaced.
struct Aircraft : std::enable_shared_from_this<Aircraft> {
  static constexpr std::string_view kParked = "parked";

  Aircraft(const models::FleetRow& row, std::shared_ptr<BatteryState> battery);
  Aircraft(const Aircraft&) = delete;
  Aircraft& operator=(const Aircraft&) = delete;

  // A new place. With `step_s`, the time it took to get here, two heights become a rate of climb; without one it is no
  // motion and leaves the rate alone. Without a heading it keeps the one it has.
  void Place(const Geodetic& place, std::optional<double> heading_deg = std::nullopt,
             std::optional<double> step_s = std::nullopt);
  // A point of the track of the flight, if it has moved or waited long enough since the last one.
  void Remember(double now_s);
  // Everything but its names, as it stands at the opening of the day.
  void Reset(std::shared_ptr<BatteryState> battery, double opens_s);

  [[nodiscard]] Geodetic Position() const { return {latitude, longitude, altitude}; }
  [[nodiscard]] bool IsParked() const { return phase == kParked; }
  [[nodiscard]] bool IsAirborne() const;  // the phase is none of gate_out, gate_in, charge and parked
  // Every flight it had for the day has been flown.
  [[nodiscard]] bool IsFinished() const { return !HasNextFlight() && !flight; }
  [[nodiscard]] bool HasNextFlight() const { return next_flight < static_cast<std::int64_t>(flights->size()); }

  std::string aircraft_id;
  std::int64_t seats{};
  std::int64_t seat_class{};
  std::string asset_id;
  std::string type_id;
  std::string label;
  std::string vertiport;
  std::string stand;
  double latitude{};
  double longitude{};
  double altitude{};
  std::optional<double> heading;
  std::string phase{kParked};  // a text: hand flying and tests have names of their own
  FlightPtr flight;
  RoutePtr route;
  std::int64_t index{};  // of the phase in the route
  double elapsed{};      // seconds in it
  double ready_s{};
  std::shared_ptr<std::vector<std::string>> flights;  // never null
  std::int64_t next_flight{};
  Permit clearance;
  PartPtr<Hold> hold;
  double hold_seconds{};
  std::int64_t completed{};
  std::int64_t cancelled{};
  std::shared_ptr<BatteryState> energy;  // never null, a new one with every reset
  std::int64_t passengers{};
  double speed_mps{};
  double climb_mps{};
  std::optional<double> placed_altitude;
  HoldPlace hold_slot;
  std::shared_ptr<contracts::Telemetry> telemetry;  // never null; an empty one before the first answer of a pilot
  bool pilot_active{};
  PartPtr<HandFlownLeg> external;  // null: nobody flies it by hand
  bool failed{};
  std::shared_ptr<std::vector<TrailPoint>> trail;  // never null
  std::optional<std::string> trail_flight;
  PartPtr<Unloading> unloading;
  std::optional<double> departed_s;
  std::shared_ptr<Instruction> instruction;  // never null
  PartPtr<GroundJob> ground;
  std::int64_t gate_revision{};
};
using AircraftPtr = std::shared_ptr<Aircraft>;
using AircraftTable = Table<Aircraft>;  // in the order of the schedule

// ---- before a departure ------------------------------------------------------------------------

// A flight on a pair of pads and the route between them.
struct PlannedFlight {
  FlightPtr flight;
  RoutePtr route;
};
struct RejectedPads {
  std::string departure_fato;
  std::string arrival_fato;
  std::string reason;
};
// Every pair of pads a stand offers a flight, the answer of fato_assignment.
struct DepartureOptions {
  std::vector<PlannedFlight> available;
  std::vector<RejectedPads> rejected;  // written into the decision `allocate`
};

// Who comes to an entry one after the other: a port, or one pad of it.
struct EntryKey {
  std::string vertiport;
  std::optional<std::string> fato;
  friend bool operator==(const EntryKey&, const EntryKey&) = default;
};
struct EntryBooking {
  EntryKey key;
  double entry_s{};
  double departure_s{};
  std::optional<double> landing_offset_s;
};

// A bay for the way in: the route that leads through it, and whether this call reserved it.
struct WaitingRoute {
  RoutePtr route;
  PartPtr<BayReservation> reservation;
  bool created{};
};

struct PreparedDeparture {
  AircraftPtr aircraft;
  FlightPtr flight;
  RoutePtr route;
  RoutePtr base_route;  // before the leg to the bay was added
  std::optional<PadKey> pad;  // from here on only with pilots
  std::optional<DepartureDecision> authority;
  PartPtr<BayReservation> waiting;
  bool waiting_created{};
  bool terminal_created{};
};

// ---- on the way in -----------------------------------------------------------------------------

// Where an arrival could go instead. The same answer lasts as long as the place it was asked for.
struct ReviewedRouteKey {
  std::string fato;
  std::string stand;
  std::array<double, 3> rejoin{};         // where the approach goes on: latitude, longitude, altitude
  std::array<double, 3> descent_start{};  // the first point of the present descent
  std::vector<std::array<double, 3>> kept;  // the points of it that stay, up to the bay; none without a bay to keep
  bool any_way{};                           // also over places that the way to the old pad does not touch
  friend bool operator==(const ReviewedRouteKey&, const ReviewedRouteKey&) = default;
};
struct ReviewedRouteKeyHash {
  [[nodiscard]] std::size_t operator()(const ReviewedRouteKey& key) const noexcept;
};
struct ArrivalReview {
  using Routes =
      foundation::records::OrderedMap<ReviewedRouteKey, std::optional<PlannedFlight>, ReviewedRouteKeyHash>;
  using GroundGeometry = foundation::records::OrderedMap<RouteKey, models::RouteGeometryPtr>;

  double next_s{-std::numeric_limits<double>::infinity()};
  std::shared_ptr<Routes> routes = std::make_shared<Routes>();  // never null; an entry without a flight: no way
  PartPtr<GroundGeometry> ground_geometry;              // null until a pilot was found that can take a new route
};

}  // namespace aerodt::engine::simulation
