#pragma once

// A finite fleet flying a requested day of traffic between vertiports through a drawn network.
//
// Aircraft transfer between real stands. Shared pad, corridor and crossing reservations give each served flight a
// deterministic point trajectory and a delay breakdown.
//
//   const auto network = models::StudyNetwork::Validated(record);
//   const StudyReport day = AnalyzeStudy(network, StudyTraffic::Validated(profile));
//   Show(day.ToRecord());
//
// Pure: nothing is random beyond the seeded spread of demand, so the same network and traffic give the same day. What
// somebody sent wrongly throws foundation::text::Refusal with "field: reason".

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/managed_traffic.hpp"
#include "aerodt/engine/simulation/route_airspace.hpp"
#include "aerodt/engine/simulation/route_fleet.hpp"
#include "aerodt/engine/simulation/route_surface.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/demand_profile.hpp"
#include "aerodt/models/route_design.hpp"

namespace aerodt::engine::simulation {

inline constexpr int kStudyTrafficSchemaVersion = 1;
inline constexpr std::int64_t kMaxStudyFlights = 20000;
inline constexpr std::size_t kReplayFlights = 8000;

// ------------------------------------------------------------------------------------------------------- the traffic

// Where a flight waits that cannot land yet.
enum class ArrivalManagement { kHold, kGroundDelay };
inline constexpr std::array kArrivalManagements{ArrivalManagement::kHold, ArrivalManagement::kGroundDelay};
[[nodiscard]] std::string_view NameOf(ArrivalManagement management);
[[nodiscard]] std::string_view LabelOf(ArrivalManagement management);  // in the words of the program

enum class DemandMode { kFlights, kPassengers, kSchedule };
[[nodiscard]] std::string_view NameOf(DemandMode mode);

// Flights somebody wants at one moment: a number of them, of passengers, or both.
struct ScheduleRow {
  std::string origin;
  std::string destination;
  double departure_minutes{};
  std::optional<std::int64_t> count;
  std::optional<std::int64_t> passengers;

  [[nodiscard]] std::int64_t Flights(std::int64_t seats) const;
};

struct StudyTraffic {
  std::int64_t daily_flights{600};
  std::int64_t start_minutes{390};                               // 06:30
  std::int64_t end_minutes{1290};                                // 21:30
  foundation::records::OrderedMap<std::string, double> weights;  // vertiport -> share of demand; missing ones count 1
  std::int64_t seed{1};
  ArrivalManagement arrival_management{ArrivalManagement::kHold};
  int seats{4};
  double cruise_mps{66.9};    // 130 kt, the operating profile's cruise
  double terminal_mps{47.3};  // on the links that leave and reach a FATO
  double takeoff_s{14.0};
  double landing_s{23.0};
  double departure_separation_s{60.0};
  double arrival_separation_s{90.0};
  double link_separation_m{1500.0};
  double turnaround_s{600.0};
  double max_hold_s{1800.0};
  double load_factor{0.8};
  double on_time_s{300.0};
  DemandMode demand_mode{DemandMode::kFlights};
  std::int64_t daily_passengers{1920};
  std::array<foundation::records::Number, 24> hourly_weights;  // these two are written as they came: 120 or 120.0
  int altitude_layers{1};
  foundation::records::Number layer_spacing_m{120};
  double taxi_speed_mps{1.5};
  std::optional<std::vector<StudyAircraftType>> fleet;
  std::vector<ScheduleRow> schedule;

  StudyTraffic();

  // Everything that is not given stays as above. With `ports` the fleet has to have room at them and the schedule to know them.
  [[nodiscard]] static StudyTraffic Validated(const foundation::records::Json& raw,
                                              const std::vector<FleetPort>* ports = nullptr);
  // One that was validated before. A planner's own demand mode counts as `flights`.
  [[nodiscard]] static StudyTraffic FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;

  [[nodiscard]] double OpeningS() const { return static_cast<double>(start_minutes) * 60; }
  [[nodiscard]] double ClosingS() const { return static_cast<double>(end_minutes) * 60; }
  [[nodiscard]] std::int64_t LargestCabin() const;
  [[nodiscard]] models::SegmentSpeeds Speeds() const { return {terminal_mps, cruise_mps, terminal_mps}; }
};

struct StudyRequest {
  std::string id;
  std::string origin;
  std::string destination;
  double requested_s{};
  std::int64_t passengers{};
};
// The day's requests in time order. Each hour of the window gets its share of the hourly weights; within an hour each pair
// with a route is drawn in proportion to weight(origin) x weight(destination). `ports` are those a schedule may name.
[[nodiscard]] std::vector<StudyRequest> StudyRequests(const StudyTraffic& traffic, const ReachableVertiports& reachable,
                                                      const std::vector<std::string>& ports);

// ----------------------------------------------------------------------------------------------------------- the day

enum class UnservedReason {
  kNoAircraft,
  kNoRoute,
  kOperatingWindow,
  kNoTaxiPath,
  kHoldLimit,
  kDestinationFull,
};
[[nodiscard]] std::string_view NameOf(UnservedReason reason);

struct StudyFlight {
  StudyRequest request;
  std::optional<UnservedReason> unserved;  // nothing: it was flown, and the rest is known
  std::string aircraft_id;
  std::string type_id;
  std::string origin_stand;
  std::string destination_stand;
  std::int64_t passengers{};
  std::int64_t distance_m{};
  double lift_off_s{};
  double touchdown_s{};
  double hold_s{};
  double taxi_out_s{};
  double stand_release_s{};
  double at_stand_s{};
  double departure_delay_s{};
  double arrival_delay_s{};
  int layer{};
  WaitReasons waited_for;
  std::vector<std::string> ends;  // of the links it flies, from pad to pad
  std::vector<std::string> links;
  std::vector<double> times_s;
  std::vector<std::optional<double>> altitudes_m;  // nothing for a pad
  std::vector<models::EastNorth> taxi_out_points;
  std::vector<models::EastNorth> taxi_in_points;

  [[nodiscard]] bool IsFlown() const { return !unserved.has_value(); }
  // As the replay shows it.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The planned day: which aircraft flies which request when.
struct StudyDay {
  std::vector<StudyFlight> flights;  // in the order of the requests
  std::unique_ptr<StudyFleet> fleet;  // as it stands at the end
  // How long the pads and links were in use inside the operating window.
  std::vector<std::vector<double>> pads_busy_s;   // by vertiport and FATO of the network
  std::vector<std::vector<double>> links_busy_s;  // by link and layer; one layer for all but cruise links
  std::vector<SurfaceModel> surfaces;             // by vertiport
  std::int64_t connected_pairs{};
};
[[nodiscard]] StudyDay PlanStudyDay(const models::StudyNetwork& network, const models::RouteGraph& graph,
                                    const StudyTraffic& traffic);

// -------------------------------------------------------------------------------------------------------- the report

struct DelaySpread {
  std::int64_t count{};
  double mean_s{};
  double p50_s{};
  double p95_s{};
  double max_s{};

  [[nodiscard]] static DelaySpread Of(std::vector<double> values);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Counts by reason in the order in which each was first met.
using ReasonCounts = foundation::records::OrderedMap<std::string, std::int64_t>;

struct StudyTotals {
  std::int64_t planned{};
  std::int64_t completed{};
  std::int64_t on_time{};
  std::int64_t affected{};  // held or late
  std::int64_t planned_passengers{};
  std::int64_t transported_passengers{};
  DelaySpread departure_delay;
  DelaySpread arrival_delay;
  DelaySpread hold;  // of those that were held
  double hold_total_s{};
  std::int64_t peak_airborne{};
  double flight_km{};
  double mean_flight_time_s{};
  std::int64_t fleet_size{};
  ReasonCounts unmet_passenger_reasons;
  ReasonCounts unresolved_reasons;
  ReasonCounts delay_reasons;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct StudyHour {
  std::int64_t hour{};
  std::int64_t requested{};
  std::int64_t departures{};
  std::int64_t arrivals{};
  double hold_aircraft_minutes{};
  std::int64_t peak_airborne{};
};

struct StudyPortUse {
  std::string id;
  std::string name;
  std::int64_t departures{};
  std::int64_t arrivals{};
  std::int64_t peak_hour_movements{};
  double mean_departure_delay_s{};
  double mean_hold_s{};
  std::int64_t held_arrivals{};
  double fato_utilization{};
  SurfaceModel surface{SurfaceModel::kRepresentative};
};

struct StudyLinkUse {
  std::string id;
  std::string from;
  std::string to;
  models::RouteSegment segment{models::RouteSegment::kCruise};
  std::int64_t length_m{};
  std::int64_t flights{};
  std::int64_t forward{};
  std::int64_t peak_hour_one_way{};
  double capacity_per_hour{};
  double occupied_fraction{};
  double peak_utilization{};
};

struct StudyPairUse {
  std::string origin;
  std::string destination;
  std::string origin_name;
  std::string destination_name;
  std::int64_t flights{};
  double distance_km{};
  double mean_flight_time_s{};
  double mean_arrival_delay_s{};
  double mean_hold_s{};
};

struct DelayBin {
  std::string_view label;
  std::int64_t count{};
};

// The day's timetable over the network and what it adds up to.
struct StudyReport {
  models::StudyNetwork network;
  StudyTraffic traffic;
  std::vector<models::DesignFinding> checks;
  StudyDay day;
  StudyTotals totals;
  double last_s{};  // the end of the window, or when the last aircraft is at its stand
  std::vector<StudyHour> hours;
  std::vector<StudyPortUse> vertiports;
  std::vector<StudyLinkUse> links;
  std::vector<StudyPairUse> pairs;  // the most flown first
  std::vector<DelayBin> delay_bins;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Throws foundation::text::Refusal when the network cannot carry a flight; CheckNetwork says why.
[[nodiscard]] StudyReport AnalyzeStudy(models::StudyNetwork network, StudyTraffic traffic);

// What a caller can choose from: the defaults and the limits.
[[nodiscard]] foundation::records::Json StudyTrafficOptions();

}  // namespace aerodt::engine::simulation
