#pragma once

// A day of flights from a request: demand, routes, dispatch, file.
//
//   GenerationSources sources{.ports = ..., .network = ..., ...};
//   const GeneratedTimetable day = GenerateTimetable(request, sources, progress);
//   Store(day.file);                       // the schedule as the twin reads it
//   Show(day.ToRecord().At("review"));     // what an operator looks through before it flies
//
// The network owns routes and altitudes. Experiments with demand compare feasible timetables under the same rules and never
// alter a flight after dispatch.

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/demand_profile.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/rotation_dispatch.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/timetable_capacity.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/solutions/aam/mission/leg_timings.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"
#include "aerodt/solutions/aam/mission/timetable_request.hpp"
#include "aerodt/solutions/aam/mission/turnaround_planning.hpp"

namespace aerodt::solutions::aam::mission {

// ------------------------------------------------------------------------------------------------------ how far it is

// Dispatch contains the checks of stands, slots and energy.
enum class GenerationPhase { kDemand, kRoutes, kDispatch, kFile };
struct GenerationPhaseInfo {
  GenerationPhase phase;
  std::string_view name;
  std::string_view label;     // in the words of the program
  std::int64_t end_percent;  // of the whole run
};
[[nodiscard]] std::span<const GenerationPhaseInfo> GenerationPhases();

// Told as (percent, phase, message) on the thread that generates. May throw to give up.
using GenerationProgress = std::function<void(std::int64_t, std::string_view, const std::string&)>;

// ------------------------------------------------------------------------------------------------------ what it is made of

// Complete runs of one request with queues of two sizes, and which of them carried the most.
struct CapacityReference {
  struct Trial {
    std::int64_t offered{};
    std::int64_t passengers{};
    std::int64_t flights{};
  };
  foundation::records::Json key;  // everything the runs depend on
  models::HourlyPassengers served;
  std::vector<Trial> trials;
  std::int64_t chosen{};  // the queue of the best one
};

struct GenerationSources {
  // The vertiports of these ids that there are, and the network as it is now. Asked once each, in this order.
  std::function<std::shared_ptr<const TimetablePorts>(const std::vector<std::string>& ids)> ports;
  std::function<std::shared_ptr<const models::RouteNetwork>()> network;
  // Looks at the roofs over the same ports. May be empty: nobody does.
  std::function<std::shared_ptr<PlanningSurvey>()> survey;
  std::shared_ptr<const TimedAircraft> aircraft;
  models::OperatingProfile profile;
  models::CatalogSource catalog;
  std::shared_ptr<const models::EnergyTable> packs;
};

struct GenerationOptions {
  // The aircraft as they really stand, instead of those of the request: for the day after.
  std::optional<std::vector<models::FleetAircraft>> fleet;
  // Of an earlier request that differed in nothing but the share of the capacity: its trials are not run again. Another one is
  // put in its place when they are.
  std::shared_ptr<const CapacityReference>* capacity_reference{};
  // Only the capacity, without a day at a share of it.
  bool preview{};
};

// ------------------------------------------------------------------------------------------------------ what comes of it

// A day at a share of the capacity, or only what that share would be.
struct CapacityOutcome {
  models::CapacityReport report;
  std::vector<CapacityReference::Trial> trials;
  std::int64_t reference_flights{};
  // The people of the test queue. They only show which directions somebody wants to fly: kept apart from actual requests.
  std::optional<models::DemandPlan> probe;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The two ways to spread the requests over the hours that were compared.
struct DistributionTrial {
  std::string_view method;
  std::int64_t passengers{};
  std::int64_t flights{};
  std::int64_t group_size{};
};

struct GeneratedTimetable {
  TimetableRequest request;
  models::Timetable day;
  models::DemandPlan demand;  // of a share of the capacity: nobody by name
  std::optional<CapacityOutcome> capacity;
  std::string_view od_timing;  // the way that was kept; empty for a share of the capacity
  std::vector<DistributionTrial> distribution_trials;
  std::vector<std::string> route_notes;
  std::vector<BlockedLeg> blocked;
  std::int64_t routed_pairs{};
  std::int64_t initial_free_stands{};
  foundation::records::OrderedMap<std::string, std::string> vertiport_names;
  foundation::records::OrderedMap<std::string, std::string> waypoint_names;
  std::string file;  // flight_scheduler.hpp

  // {answer, csv, summary, notes, review}. `summary` and `notes` are the answer's own, and so are those of the review with its
  // flights: SharedRecord leaves them out, for whoever hands out one object instead of three copies.
  [[nodiscard]] foundation::records::Json ToRecord() const;
  struct SharedRecord {
    foundation::records::Json answer;
    foundation::records::Json review;
  };
  [[nodiscard]] SharedRecord ToSharedRecord() const;
};

// Throws GenerationRefused, in the words the operator is shown, for a request that cannot be built.
[[nodiscard]] GeneratedTimetable GenerateTimetable(const TimetableRequest& request, const GenerationSources& sources,
                                                   const GenerationOptions& options = {},
                                                   const GenerationProgress& progress = {});
// Only what the fleet can carry; the request is one for a share of the capacity. `options.preview` changes nothing.
[[nodiscard]] CapacityOutcome MeasureCapacity(const TimetableRequest& request, const GenerationSources& sources,
                                              const GenerationOptions& options = {}, const GenerationProgress& progress = {});

// ------------------------------------------------------------------------------------------------------ why it is empty

// What a day without flights says of itself.
struct EmptyDay {
  bool routed{};
  bool no_free_stand{};
  bool arrivals_refused{};  // no stand was free for them
  bool energy_short{};
  bool closing{};
  bool nobody{};  // no demand that the network can carry, in a day that is not a share of the capacity

  [[nodiscard]] static EmptyDay FromSummary(const foundation::records::Json& summary);
};
struct EmptyReason {
  std::string_view field;  // what to change
  std::string words;
};
[[nodiscard]] EmptyReason ReasonOf(const EmptyDay& day);

}  // namespace aerodt::solutions::aam::mission
