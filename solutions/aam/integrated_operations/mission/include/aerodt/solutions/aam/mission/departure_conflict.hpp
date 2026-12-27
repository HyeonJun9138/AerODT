#pragma once

// Whether an aircraft that takes off now would come too close to one that is in the air already.
//
// The two paths up to the queue at the destination are compared in time, with the nominal times of route_eta.hpp. An arrival
// that comes down beside the pad is compared with the climb as a place, since it may stop on its way. Nobody can foresee every
// wait and every manoeuvre: this keeps a departure on the ground and never replaces what the pilots do about each other in
// flight.

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/mission/route_eta.hpp"

namespace aerodt::solutions::aam::mission {

enum class DepartureRisk {
  kClimbMerge,        // a departure ahead is still beside the pad and climbs to the same place
  kArrivalFix,        // an arrival waits, or will stop, where the climb ends
  kApproachCrossing,  // an arrival comes down through the climb
  kEntryMerge,        // both reach the entry of the destination at nearly the same time
  kPadMerge,          // both touch down on one pad at nearly the same time, by different entries
  kSharedLeg,         // both fly the same part of the way at nearly the same time
  kRouteCrossing,     // their paths cross while both are there
};
[[nodiscard]] std::string_view NameOf(DepartureRisk risk);  // "climb_merge"

// Whether an arrival on the leg to its waiting bay is out of the climb before the departure comes, and would come back only
// behind it.
//
// `approach`: where it is, the point it turns at, the bay and the point behind the bay. It may wait in the bay for any time, so
// the bay must be clear of the whole climb; the way back is taken as if it did not wait at all. Heights do not count.
[[nodiscard]] bool HasGapAtBay(std::span<const TimedPoint> climb, std::span<const engine::contracts::Geodetic> approach,
                               const std::optional<std::array<double, 3>>& velocity_ned_mps, const PilotPolicy& policy);

// Whether a descending aircraft could stop in the climb: somewhere on its way it is too close to it.
[[nodiscard]] bool ApproachCrossesClimb(std::span<const engine::contracts::Geodetic> climb,
                                        std::span<const engine::contracts::Geodetic> approach, double horizontal_m,
                                        double vertical_m);
// The same, only for an arrival that can get there within `horizon_s`: it is near the top of the vertical climb, or it comes
// down the lane of the climb towards the pad.
[[nodiscard]] bool ApproachReachesClimb(std::span<const engine::contracts::Geodetic> climb,
                                        std::span<const engine::contracts::Geodetic> approach,
                                        const std::optional<double>& heading_deg, double speed_mps, double horizontal_m,
                                        double vertical_m, double horizon_s);

struct PathRules {
  double horizontal_m{};
  double vertical_m{};
  double spacing_s{};  // between two that arrive at one entry or on one pad
  bool shared_entry{};
  double merge_margin_s{};                                // more than the spacing, for a manoeuvre on a common part of the way
  std::optional<engine::contracts::Geodetic> climb_exit;  // the end of the climb, when the other one comes to this vertiport
  bool same_origin{};
  std::optional<double> touchdown_gap_s;  // of the departure behind the other one; only when both land on one pad
  double cruise_speed_mps{};              // 0: tracks that merge at different points of the two paths are not looked for
  bool climbing{};                        // the other one has not reached its cruise yet
};
// Compares two paths leg by leg. Both begin at the same moment.
[[nodiscard]] std::optional<DepartureRisk> RiskBetween(std::span<const TimedPoint> own, std::span<const TimedPoint> other,
                                                       const PathRules& rules);

// One departure looking at everybody else. Its own path is calculated once, when the first one needs it.
class DepartureOutlook {
 public:
  // `start`: the pad. All four stay with the caller.
  DepartureOutlook(const engine::contracts::Geodetic& start, const engine::contracts::Geodetic& climb_end,
                   const PilotPolicy& policy, const models::FlightModelCatalog& models)
      : start_(start), climb_end_(climb_end), policy_(policy), models_(models) {}

  [[nodiscard]] bool MeetsDescent(const engine::contracts::DescentInSight& descent) const;
  // Whether it could go nevertheless, because the arrival turns away to its bay first.
  [[nodiscard]] bool LeavesBehind(const engine::contracts::DescentInSight& descent) const;
  [[nodiscard]] std::optional<DepartureRisk> RiskWith(const engine::contracts::FlightInSight& flight, bool inbound);

 private:
  [[nodiscard]] std::vector<TimedPoint> PathOf(const Route& route, const EtaObservation& observed) const;
  [[nodiscard]] double DescentSeconds(const Route& route) const;  // from the entry to the touchdown

  const engine::contracts::Geodetic& start_;
  const engine::contracts::Geodetic& climb_end_;
  const PilotPolicy& policy_;
  const models::FlightModelCatalog& models_;
  std::optional<std::vector<TimedPoint>> own_;
};

}  // namespace aerodt::solutions::aam::mission
