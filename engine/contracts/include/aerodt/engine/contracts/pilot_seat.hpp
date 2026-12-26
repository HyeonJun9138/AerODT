#pragma once

// The seat of the pilots: everything the day engine and the modules around it ask of whoever flies the aircraft.
//
// The program's own pilots (solutions/aam/integrated_operations/mission) are one implementation, an adapter for a Python object
// is the other: tests put their own pilots in this seat, and those may lack most of it (`Abilities`).
//
// Everything is called on the thread that owns the engine. Between `HandOver` and `Collect` an aircraft that was handed over is
// flown by another thread: nothing else may be asked about it until its answer is there.
//
// `Start` tells "this aircraft cannot fly on" with an error of the kinds kValue, kRuntime and kSystem
// (foundation/records/problem.hpp), a step with a `PilotProblem` in its answer: the engine takes the aircraft out and the day
// goes on. Any other exception is a defect of the program and ends the tick.

#include <array>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"

namespace aerodt::engine::simulation {
class Route;         // mission_phases.hpp
struct PilotPolicy;  // decision_policy.hpp
}  // namespace aerodt::engine::simulation

namespace aerodt::engine::contracts {

// ---- one step ----

struct StepRequest {
  std::string aircraft_id;
  double seconds{};              // 0 in the step an aircraft leaves the ground in
  std::optional<Geodetic> hold;  // where to wait; nothing: follow the route
};

enum class PilotProblemKind {
  kInvalid,  // ProblemKind::kValue
  kRuntime,  // ProblemKind::kRuntime and kSystem
};
// Why an aircraft cannot fly on. The text is shown to the operator.
struct PilotProblem {
  PilotProblemKind kind{PilotProblemKind::kRuntime};
  std::string text;
};
using StepAnswer = std::variant<PilotSample, PilotProblem>;

// ---- asking PSU for a landing ----

struct ArrivalRequestSituation {
  double remaining_s{};          // flying time to the touchdown
  std::int64_t phase_index{};    // where the aircraft is on its route
  std::int64_t descent_index{};  // and where its descent begins
  bool near_entry{};             // close to the end of the corridor
};

struct ArrivalRequestDecision {
  bool due{};
  double lead_s{};  // how long before the touchdown the pilot asks
  double remaining_s{};
  std::string reason;
  std::string owner{"pilot"};
  std::optional<std::string> source;  // only of the rehearsal without pilots

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ---- times ----

// How far an aircraft is on its route, for the time that is left.
struct EtaObservation {
  std::int64_t first_index{};    // the phase it is in
  std::int64_t segment_index{};  // and the leg of that phase
  std::optional<Geodetic> position;                       // nothing: at the start of the phase
  std::optional<std::array<double, 3>> velocity_ned_mps;  // north, east, DOWN
  std::optional<double> heading_deg;
  std::optional<double> tilt_deg;         // 0 is up, 90 is forward; nothing counts as 0
  std::optional<std::int64_t> end_index;  // the first phase that no longer counts; nothing: to the end of the route
};

// One question for the flying time from the pad to the queue at the other end.
struct EntryRequest {
  foundation::records::PartPtr<const simulation::Route> route;
  std::optional<double> heading_deg;  // at the end of the taxi out
};

// ---- what a prediction needs of a flight ----

struct PredictionPlan {
  std::vector<PredictionWaypoint> legs;                   // every leg of the flight, the first one first
  foundation::records::PartPtr<const simulation::PilotPolicy> policy;  // the rules it flies by
  double max_speed_mps{};                                 // and its own speed limit
};

// ---- the seat ----

// What a seat can do. The engine decides differently without: see docs/architecture/day_engine.md, section 4.
struct PilotSeatAbilities {
  bool steps_in_background{true};       // `HandOver`; without it every aircraft is flown and observed before the next one
  bool steps_in_batches{true};          // a Python object that takes several aircraft at once
  bool departure_traffic{true};         // `DepartureTraffic`
  bool separation{true};                // `SeparationCandidates`, `SeparationClear`
  bool traffic_intent{true};            // `SetTraffic`
  bool traffic_commands{true};          // `CommandTraffic`
  bool entry_estimates{true};           // `EstimateToEntry`
  bool warm_up_batch{true};             // `EstimateMany`
  bool cached_entry_estimate{true};     // `CachedEntryEstimate`
  bool prepared_entry_estimate{true};   // `PrepareEntryEstimate`
  bool remaining_route_estimate{true};  // `RemainingRouteEstimate`
  bool arrival_request{true};           // `DecideArrivalRequest`
  bool landing_yaw{true};               // `SetLandingYaw`
  bool arrival_replacement{true};       // `CanReplaceArrival`, `ReplaceArrival`
};

class PilotSeat {
 public:
  // The answers of one tick by aircraft: those with a command first, then those that only read their slot back.
  using Instructions = foundation::records::OrderedMap<std::string, PilotInstruction>;
  using Progress = std::function<void(int done, int total)>;

  PilotSeat() = default;
  PilotSeat(const PilotSeat&) = delete;
  PilotSeat& operator=(const PilotSeat&) = delete;
  virtual ~PilotSeat() = default;

  [[nodiscard]] virtual std::string_view Mode() const = 0;  // published with every aircraft
  [[nodiscard]] virtual PilotSeatAbilities Abilities() const = 0;
  // Whether answering takes the lock of Python. The engine then keeps it for the whole tick.
  [[nodiscard]] virtual bool IsPython() const { return false; }

  // ---- the life of a flight ----
  // Puts the aircraft on the pad of its route. A flight it still has ends first, also when the new one cannot begin.
  virtual void Start(const std::string& aircraft_id, std::shared_ptr<const simulation::Route> route,
                     std::optional<double> heading_deg) = 0;
  virtual void Finish(const std::string& aircraft_id) = 0;  // an aircraft without a flight is fine
  // Waits for every step that is under way and ends all flights. The seat can be used again.
  virtual void Close() = 0;

  // ---- the intent of the next step ----
  virtual void SetTraffic(const std::string& aircraft_id, double right_m, double speed_factor) = 0;
  // False when it is too late for another heading of the landing, or without a flight.
  virtual bool SetLandingYaw(const std::string& aircraft_id, double heading_deg) = 0;
  [[nodiscard]] virtual bool CanReplaceArrival(const std::string& aircraft_id) const = 0;
  // Flies the end of `route` from now on. False: refused, the old route goes on.
  virtual bool ReplaceArrival(const std::string& aircraft_id, std::shared_ptr<const simulation::Route> route) = 0;

  // ---- the physics of a tick ----
  // Another thread flies the step, from now on or from `Collect` on: the seat decides which order is the quickest.
  virtual void HandOver(StepRequest request) = 0;
  // Waits for all of them; the answers in the order they were handed over. Nothing is left behind, also after an exception. A
  // tick that ends early calls it as well and forgets the answers, otherwise the next tick would read them.
  virtual std::vector<StepAnswer> Collect() = 0;
  virtual StepAnswer Advance(const StepRequest& request) = 0;  // on this thread

  // ---- decisions ----
  // What each pilot does about the traffic, and which slot it reads back to PSU. Remembers what each was told last.
  virtual Instructions CommandTraffic(std::span<const TrafficRow> rows, const simulation::PilotPolicy& policy,
                                      double now_s) = 0;
  [[nodiscard]] virtual ArrivalRequestDecision DecideArrivalRequest(const ArrivalRequestSituation& situation) const = 0;
  // The aircraft that climb out of the same vertiport and are in the way, by flight.
  [[nodiscard]] virtual std::vector<DepartureBlocker> DepartureTraffic(const Geodetic& start, const Geodetic& climb_end,
                                                                       std::span<const DepartingAircraft> others,
                                                                       const simulation::PilotPolicy& policy) const = 0;
  // Places a waiting aircraft could move to, the best one first; none when it may not move sideways. `rows` holds all
  // aircraft, the own one among them.
  [[nodiscard]] virtual std::vector<Geodetic> SeparationCandidates(const SeparationRow& own,
                                                                   std::span<const SeparationRow> rows,
                                                                   const simulation::PilotPolicy& policy) const = 0;
  // Whether it can fly there (still) without meeting anybody.
  [[nodiscard]] virtual bool SeparationClear(const SeparationRow& own, const Geodetic& target,
                                             std::span<const SeparationRow> rows,
                                             const simulation::PilotPolicy& policy) const = 0;

  // ---- times ----
  // From the pad to the queue at the other end. An estimate is kept for everybody who asks the same question again.
  virtual void EstimateMany(std::span<const EntryRequest> requests, const Progress& progress) = 0;
  virtual std::optional<double> EstimateToEntry(const EntryRequest& request) = 0;
  // Nothing when nobody has asked for this one before.
  [[nodiscard]] virtual std::optional<double> CachedEntryEstimate(const EntryRequest& request) = 0;
  // True once `CachedEntryEstimate` can answer.
  virtual bool PrepareEntryEstimate(const EntryRequest& request) = 0;
  [[nodiscard]] virtual double RemainingRouteEstimate(const simulation::Route& route, const simulation::PilotPolicy& policy,
                                                      const EtaObservation& observed) const = 0;

  // ---- a day and its screens ----
  // The weather every flight of the day leaves in, for these aircraft types; nothing: the standard atmosphere. Refused
  // (std::invalid_argument) while an aircraft flies and for a type without a library that knows weather.
  virtual void SetDepartureWeather(const std::optional<FlightWeather>& weather, std::span<const std::string> asset_ids) = 0;
  // A copy; nothing for an aircraft without a flight. Not while a step is under way.
  [[nodiscard]] virtual std::optional<PredictionPlan> PlanOf(const std::string& aircraft_id) const = 0;
};

}  // namespace aerodt::engine::contracts
