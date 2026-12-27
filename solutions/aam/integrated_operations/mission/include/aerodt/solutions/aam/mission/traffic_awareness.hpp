#pragma once

// Observed traffic -> bounded pilot intent. Never writes aircraft positions.
//
// Constant-velocity closest approach is a short-horizon warning, not a route or terrain
// clearance. Every proposed lateral manoeuvre is checked against all the nearby traffic
// again; unavailable lateral room leaves a warning and speed control.

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <tuple>
#include <vector>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::Geodetic;
using engine::contracts::ObservedMotion;
using engine::contracts::TrafficAction;
using engine::contracts::TrafficCommand;
using engine::contracts::TrafficRow;
using engine::simulation::PilotPolicy;

using Offset = std::array<double, 3>;    // north, east, up; metres
using Velocity = std::array<double, 3>;  // north, east, up; m/s

struct ClosestApproach {
  double time_s{};
  double horizontal_m{};
  double vertical_m{};
};

[[nodiscard]] Offset RelativePosition(const Geodetic& from, const Geodetic& to);
[[nodiscard]] Velocity ObservedVelocity(const ObservedMotion& motion);
[[nodiscard]] ClosestApproach Closest(const Offset& offset, const Velocity& own, const Velocity& other, double horizon_s);
[[nodiscard]] bool Arriving(const TrafficRow& row);

// One strict order for merging/paused arrivals, independent of heading.
//
// A stopped aircraft has no forward velocity. Retaining the old nearest neighbour there can
// form A -> B -> A forever. Low charge comes first, then PSU commitments precede uncommitted
// requests; identity breaks ties without fleet iteration order.
using ArrivalPriority = std::tuple<int, std::int64_t, double, bool, double, double, double, std::string>;
[[nodiscard]] ArrivalPriority PriorityOfArrival(const TrafficRow& row);
// The same for all of them together, with the slots PSU gave within one pad.
[[nodiscard]] std::vector<ArrivalPriority> MergePriorities(std::span<const TrafficRow> observations);

struct ResumedApproach {
  Velocity velocity{};
  double duration_s{};
};
// Tests the actual next approach segment, not the velocity of a stopped hold.
//
// The bounded straight segment is a release check only. Native guidance still owns
// acceleration, descent, rotor readiness and the resulting trajectory.
[[nodiscard]] std::optional<ResumedApproach> ResumeOfApproach(const Geodetic& position, const std::optional<Geodetic>& target,
                                                              const PilotPolicy& policy, double horizon_s);

class TrafficAwareness {
 public:
  using Commands = foundation::records::OrderedMap<std::string, TrafficCommand>;

  // The command of every aircraft that has one, in the order of their identifiers.
  Commands Decide(std::span<const TrafficRow> observations, const PilotPolicy& policy, double now_s);

  // What each pilot was last told; a manoeuvre is kept until the traffic has cleared.
  Commands previous;
};

}  // namespace aerodt::solutions::aam::mission
