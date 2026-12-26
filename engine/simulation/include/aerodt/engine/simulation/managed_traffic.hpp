#pragma once

// A day of point traffic in which every clash is put to the traffic manager.
//
// Flights are made from a daily count and planned one after another. A flight is a point with a timetable over its route.
// Planning a flight means walking its timetable in time order and, wherever it would meet something already planned, stopping
// to ask the PSU seat what to do:
//
//   departure_fato   its take-off FATO is in use at the moment it wants it
//   arrival_entry    its place in the arrival stream is taken
//   in_trail         it would enter a link too close behind one going the same way
//   crossing         it would pass a waypoint too close to one crossing its path
//   arrival_fato     its landing FATO is in use when it gets there
//   no_stand         no stand is free at its destination when it has landed
//   late             its delay has grown past the late threshold
//
// The seat answers with an action (wait on the ground, hold at the waypoint before, slow down, take another route, another
// FATO or another level, divert, cancel). The engine checks that the action can be done, applies it, and looks again; an
// action that cannot be done is refused and the seat is asked for the next. Every question and answer is kept as an event,
// which is what the lab shows: what happened, where, which rule answered and what it cost.
//
// The engine holds no judgement of its own. Nothing is random beyond the seeded spread of demand, so the same network,
// traffic and seat give the same day.
//
//   RulebookSeat seat(rulebook);
//   const TrafficDayReport day = AnalyzeTraffic(StudyNetwork::Validated(network), TrafficProfile::Validated(traffic), seat,
//   order);

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/route_design.hpp"

namespace aerodt::engine::simulation {

inline constexpr int kTrafficSchemaVersion = 1;
inline constexpr std::int64_t kMaxTrafficFlights = 6000;
inline constexpr std::size_t kMaxTrafficEvents = 30000;

// --------------------------------------------------------------------------------------------- what is asked and answered

enum class TrafficSituation { kDepartureFato, kArrivalEntry, kInTrail, kCrossing, kArrivalFato, kNoStand, kLate };
inline constexpr std::array kTrafficSituations{TrafficSituation::kDepartureFato, TrafficSituation::kArrivalEntry,
                                               TrafficSituation::kInTrail,       TrafficSituation::kCrossing,
                                               TrafficSituation::kArrivalFato,   TrafficSituation::kNoStand,
                                               TrafficSituation::kLate};
[[nodiscard]] std::string_view NameOf(TrafficSituation situation);
[[nodiscard]] std::optional<TrafficSituation> TrafficSituationNamed(std::string_view name);

enum class TrafficAction {
  kGroundWait,
  kAirHold,
  kWaitOnFato,
  kSlowDown,
  kReroute,
  kOtherFato,
  kChangeLevel,
  kDivert,
  kCancel,
  kCarryOn,
};
inline constexpr std::array kTrafficActions{TrafficAction::kGroundWait, TrafficAction::kAirHold,   TrafficAction::kWaitOnFato,
                                            TrafficAction::kSlowDown,   TrafficAction::kReroute,   TrafficAction::kOtherFato,
                                            TrafficAction::kChangeLevel, TrafficAction::kDivert,   TrafficAction::kCancel,
                                            TrafficAction::kCarryOn};
[[nodiscard]] std::string_view NameOf(TrafficAction action);
[[nodiscard]] std::optional<TrafficAction> TrafficActionNamed(std::string_view name);

// What can be done about what. The first is also what an empty rulebook does.
[[nodiscard]] std::span<const TrafficAction> AllowedActions(TrafficSituation situation);
[[nodiscard]] bool IsAllowed(TrafficSituation situation, TrafficAction action);

// The figures a rule may look at.
struct TrafficFigures {
  double needed_s{};  // to be out of the way
  double delay_s{};   // of the flight so far: the two below and the slow legs
  double ground_wait_s{};
  double held_s{};
  std::int64_t passengers{};
  double distance_km{};
  double flight_time_s{};
  double reserve_s{};        // of the endurance, after the flight and its holds
  std::int64_t alternatives{};  // routes that were not tried yet
  int levels{};
  int hour{};
  bool airborne{};
  bool landing_only_fato{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct TrafficAnswer {
  std::optional<std::string> rule;
  TrafficAction action{TrafficAction::kGroundWait};
  std::optional<double> limit;  // seconds, or percent of slowing down
};

// The PSU as this engine asks it: one situation in, one action out. `refused` are the rules that were tried already and could
// not be carried out; one without a name is an empty text. Nothing is answered when nothing is left.
class TrafficSeat {
 public:
  virtual ~TrafficSeat() = default;
  [[nodiscard]] virtual std::optional<TrafficAnswer> Decide(TrafficSituation situation, const TrafficFigures& figures,
                                                            std::span<const std::string> refused) = 0;
};

// Flights asking within the same stretch are taken in the manager's order of preference.
enum class TrafficOrderKey { kRequest, kPassengers, kDistance };
inline constexpr std::array kTrafficOrderKeys{TrafficOrderKey::kRequest, TrafficOrderKey::kPassengers,
                                              TrafficOrderKey::kDistance};
[[nodiscard]] std::string_view NameOf(TrafficOrderKey key);
[[nodiscard]] std::optional<TrafficOrderKey> TrafficOrderKeyNamed(std::string_view name);
struct TrafficOrder {
  TrafficOrderKey key{TrafficOrderKey::kRequest};
  double window_s{0.0};
};

// ------------------------------------------------------------------------------------------------------- the traffic

struct TrafficProfile {
  std::int64_t daily_flights{600};
  std::int64_t start_minutes{390};
  std::int64_t end_minutes{1290};
  foundation::records::OrderedMap<std::string, double> weights;  // of the vertiports; not named: 1
  std::int64_t seed{1};
  int seats{4};
  int altitude_levels{1};
  double cruise_mps{66.9};
  double terminal_mps{47.3};
  double takeoff_s{14.0};
  double landing_s{23.0};
  double departure_separation_s{60.0};
  double arrival_separation_s{90.0};
  double link_separation_m{1500.0};
  double crossing_separation_s{25.0};
  double turnaround_s{600.0};
  double load_factor{0.8};
  double on_time_s{300.0};
  double late_s{600.0};
  double endurance_s{2700.0};
  // Older studies have neither a mixed FATO gap nor an arrival meter.
  std::optional<double> mixed_separation_s;
  std::optional<double> entry_separation_s;
  bool entry_per_fato{true};  // else for the whole vertiport

  // Everything that is not given stays as above. Throws foundation::text::Refusal with "field: reason".
  [[nodiscard]] static TrafficProfile Validated(const foundation::records::Json& raw);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] models::SegmentSpeeds Speeds() const { return {terminal_mps, cruise_mps, terminal_mps}; }
};

struct TrafficRequest {
  std::string id;
  std::string origin;
  std::string destination;
  double requested_s{};
  std::int64_t passengers{};
};

// Which vertiports each one reaches.
using ReachableVertiports = foundation::records::OrderedMap<std::string, std::vector<std::string>>;
// The day's requests in time order.
[[nodiscard]] std::vector<TrafficRequest> DayRequests(const TrafficProfile& traffic, const ReachableVertiports& reachable);

// --------------------------------------------------------------------------------------------------------- calendars

struct FreeTime {
  double at_s{};
  std::string blocker;  // the first flight in the way, empty when none is
};

// Moments flights enter one link one way (or one level of it), each kept a gap from the others.
class PassingCalendar {
 public:
  [[nodiscard]] FreeTime Earliest(double at_s, double gap_s) const;
  void Add(double at_s, const std::string& flight);

 private:
  struct Passing {
    double at_s{};
    std::string flight;
  };
  std::vector<Passing> passings_;
};

// Stretches one FATO or one stand is in use.
class UseCalendar {
 public:
  [[nodiscard]] FreeTime Earliest(double at_s, double duration_s) const;
  void Add(double start_s, double end_s, const std::string& flight);

 private:
  struct Use {
    double start_s{};
    double end_s{};
    std::string flight;
  };
  std::vector<Use> uses_;
};

class FatoCalendar {
 public:
  explicit FatoCalendar(const TrafficProfile& traffic);
  // `extra_s` is how long a landing stays on it for a stand.
  [[nodiscard]] FreeTime Earliest(double at_s, models::PadUse use, double extra_s = 0.0) const;
  void Add(double at_s, models::PadUse use, const std::string& flight, double extra_s = 0.0);

 private:
  struct Operation {
    models::PadUse use;
    double gap_s{};
    double duration_s{};
    PassingCalendar starts;  // only with a mixed gap
  };
  [[nodiscard]] const Operation& Of(models::PadUse use) const { return operations_[use == models::PadUse::kTakeoff ? 0 : 1]; }

  UseCalendar occupancy_;
  std::optional<double> mixed_gap_s_;
  std::array<Operation, 2> operations_;
};

// Moments flights pass one waypoint, with the way each came and went.
class CrossingCalendar {
 public:
  [[nodiscard]] FreeTime Earliest(double at_s, double gap_s, std::size_t came, std::size_t went) const;
  void Add(double at_s, const std::string& flight, std::size_t came, std::size_t went);

 private:
  struct Passing {
    double at_s{};
    std::string flight;
    std::size_t came{};
    std::size_t went{};
  };
  std::vector<Passing> passings_;
};

// ----------------------------------------------------------------------------------------------------------- the day

enum class TrafficPlaceKind { kFato, kLink, kWaypoint, kVertiport };
[[nodiscard]] std::string_view NameOf(TrafficPlaceKind kind);
struct TrafficPlace {
  TrafficPlaceKind kind{TrafficPlaceKind::kFato};
  std::string id;
};

// What an answer cost.
struct AbsorbedDelay {
  double ground_s{};
  double hold_s{};
  double slow_s{};
  double fato_wait_s{};
  double extra_m{};
};

// Exact here; the record has everything to a tenth of a second.
struct TrafficEvent {
  std::string flight;
  TrafficSituation situation{TrafficSituation::kDepartureFato};
  double at_s{};
  double needed_s{};
  TrafficPlace place;
  std::string other;  // the flight in the way
  std::optional<std::string> rule;
  std::optional<TrafficAction> action;  // nothing: unresolved
  AbsorbedDelay absorbed;
  std::vector<std::string> refused;  // the rules that could not be carried out
  TrafficFigures figures;

  [[nodiscard]] foundation::records::Json ToRecord(std::size_t number) const;
};

enum class TrafficFlightStatus { kCompleted, kDiverted, kCancelled, kUnresolved };
[[nodiscard]] std::string_view NameOf(TrafficFlightStatus status);

// The timetable of a flight that is flown, to a tenth of a second.
struct FlownTraffic {
  double lift_off_s{};
  double touchdown_s{};
  double pad_release_s{};
  double fato_wait_s{};
  double ground_delay_s{};
  double hold_s{};
  double slow_s{};
  double arrival_delay_s{};
  int level{};
  std::int64_t extra_m{};
  std::vector<std::string> ends;  // of the links it flies
  std::vector<double> arrive_s;
  std::vector<double> leave_s;
};

struct TrafficFlight {
  std::size_t number{};  // of its request
  TrafficRequest request;
  TrafficFlightStatus status{TrafficFlightStatus::kCompleted};
  std::string diverted_to;            // when it was
  std::optional<FlownTraffic> flown;  // completed or diverted

  [[nodiscard]] bool IsFlown() const { return flown.has_value(); }
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One thread at a time.
class TrafficDay {
 public:
  // The seat has to outlive the day.
  TrafficDay(const models::StudyNetwork& network, const TrafficProfile& traffic, TrafficSeat& seat,
             bool all_arrival_fatos = false);

  [[nodiscard]] const models::RouteGraph& Graph() const { return graph_; }
  [[nodiscard]] const TrafficProfile& Traffic() const { return traffic_; }
  [[nodiscard]] ReachableVertiports Reachable() const;
  // The routes from one vertiport to another, quickest first; null when there is none.
  [[nodiscard]] const std::vector<models::RoutePath>* RoutesBetween(const std::string& origin,
                                                                    const std::string& destination) const;
  [[nodiscard]] FatoCalendar& Fato(std::string_view end);
  [[nodiscard]] std::vector<UseCalendar>& Stands(const std::string& vertiport);
  [[nodiscard]] const std::vector<TrafficFlight>& Flights() const { return flights_; }
  [[nodiscard]] const std::vector<TrafficEvent>& Events() const { return events_; }

  // Plans the requests in the given order; one without a route is left out.
  void Run(const std::vector<TrafficRequest>& requests, const TrafficOrder& order = {});
  void PlanFlight(const TrafficRequest& request, std::size_t number = 0);

 private:
  struct Port {
    std::string id;
    models::StudyPlace place;
    models::PathsByDestination routes;
    std::vector<UseCalendar> stands;
  };
  // Seconds at the ends of a route, or on its legs, in the order in which they were added.
  class Stretches;
  struct Plan;
  struct Clash;
  struct Timetable {
    std::vector<double> arrive_s;
    std::vector<double> leave_s;
  };

  [[nodiscard]] Timetable TimetableOf(const Plan& plan) const;
  [[nodiscard]] std::optional<Clash> FirstClash(const Plan& plan) const;
  [[nodiscard]] std::pair<std::size_t, FreeTime> FreeStand(std::size_t port, double on_stand_s) const;
  Timetable Commit(const std::string& flight, const Plan& plan);
  [[nodiscard]] std::optional<AbsorbedDelay> Apply(const TrafficRequest& flight, Plan& plan, const Clash& clash,
                                                   const TrafficAnswer& answer);
  // Puts one situation to the seat until an answer can be carried out, and keeps it as an event.
  [[nodiscard]] std::optional<TrafficAction> Ask(const TrafficRequest& flight, Plan& plan, const Clash& clash);
  [[nodiscard]] PassingCalendar& Lane(const models::RouteLeg& leg, int level);
  [[nodiscard]] const PassingCalendar& Lane(const models::RouteLeg& leg, int level) const;
  [[nodiscard]] std::size_t EntryOf(std::size_t landing_end) const;

  TrafficProfile traffic_;
  TrafficSeat& seat_;
  models::SegmentSpeeds speeds_;
  models::RouteGraph graph_;
  std::vector<Port> ports_;
  std::unordered_map<std::string, std::size_t> port_index_;
  std::vector<std::size_t> port_of_end_;     // of a pad
  std::vector<FatoCalendar> fatos_;          // by end
  std::vector<PassingCalendar> entries_;     // the arrival streams, by pad or by vertiport
  std::vector<PassingCalendar> lanes_;       // by link, direction and level
  std::vector<CrossingCalendar> crossings_;  // by end and level
  std::vector<TrafficEvent> events_;
  std::vector<TrafficFlight> flights_;
};

struct TrafficDayReport {
  foundation::records::Json network;
  TrafficProfile traffic;
  std::vector<models::DesignFinding> checks;
  std::vector<TrafficFlight> flights;
  std::vector<TrafficEvent> events;

  // With the sums of the day, by situation, by hour and by place.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Runs the day with the PSU seat, over the requests of the profile or those that are given: valid ones, on connected pairs.
// Throws foundation::text::Refusal when the network cannot be flown.
[[nodiscard]] TrafficDayReport AnalyzeTraffic(const models::StudyNetwork& network, const TrafficProfile& traffic,
                                              TrafficSeat& seat, const TrafficOrder& order = {},
                                              const std::vector<TrafficRequest>* requests = nullptr);

// What a caller can choose from: the actions of each situation, the defaults and the limits.
[[nodiscard]] foundation::records::Json TrafficOptions();

}  // namespace aerodt::engine::simulation
