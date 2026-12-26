// The phases of a planned flight: a plan's legs over the real ground, the cruise in its lane.
#include <algorithm>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/route_clearance.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

namespace {

constexpr double kRoomForAirframeM = 20.0;

// The narrowest corridor that the cruise of a supplied way passes.
[[nodiscard]] double NarrowestCorridor(const models::ResolvedAirPath* supplied) {
  std::optional<double> narrowest;
  if (supplied) {
    for (const models::AirPathLink& link : supplied->links) {
      if (link.segment == "F") narrowest = narrowest ? MinOf(*narrowest, link.width_m) : link.width_m;
    }
  }
  return narrowest.value_or(models::kOrdinaryCorridorWidthM);
}

[[nodiscard]] std::vector<Geodetic> Places(const models::FlightLeg& leg, const PlannedAltitude& altitude_of) {
  std::vector<Geodetic> places;
  places.reserve(leg.path.size());
  for (const models::PlanPoint& point : leg.path)
    places.push_back({point.latitude_deg, point.longitude_deg, altitude_of(point)});
  return places;
}

}  // namespace

PhaseList ProjectedPhases(const models::FlightPlan& plan, const models::ResolvedAirPath* supplied,
                          const PlannedAltitude& altitude_of, const DeckAltitude& deck_at, const RouteClearance* clearance) {
  std::vector<std::shared_ptr<Phase>> phases;
  phases.reserve(plan.legs.size());
  for (const models::FlightLeg& leg : plan.legs) {
    if (leg.stage == FlightStage::kCharge) continue;
    std::vector<Geodetic> points = Places(leg, altitude_of);
    PhaseDetail detail;
    detail.segment = std::string(models::PlanStageOf(leg.stage).segment);
    detail.right_offset_m = 0.0;
    detail.right_room_m = 0.0;
    if (leg.stage == FlightStage::kCruise) {
      const double width_m = NarrowestCorridor(supplied);
      detail.right_offset_m = MinOf(models::kRightOffsetM, width_m / 4);
      detail.right_room_m = MaxOf(0.0, width_m / 2 - *detail.right_offset_m - kRoomForAirframeM);
      points = models::RightCruise(points, *detail.right_offset_m);
    }
    detail.supplied_waypoints = leg.waypoints;
    detail.taxi_nodes = leg.taxi ? leg.taxi->route.nodes : std::vector<std::string>();
    // Where the rotors point through this stage, so a flight nobody is measuring still reports the mode it is being flown in.
    const models::StageTilt tilt = models::TiltOf(leg.stage);
    detail.tilt_deg = {tilt.start_deg, tilt.end_deg};
    if (leg.taxi) detail.ground_motion = leg.taxi->motion;
    phases.push_back(std::make_shared<Phase>(models::NameOf(leg.stage), leg.name, std::move(points), leg.duration_s,
                                             leg.speed_mps, std::move(detail)));
  }
  if (clearance) {
    const PadGround pad_ground{deck_at(plan.departure.vertiport) - plan.departure.deck_height_m,
                               deck_at(plan.arrival.vertiport) - plan.arrival.deck_height_m};
    clearance->Protect(phases, (pad_ground.takeoff_m + pad_ground.landing_m) / 2.0, pad_ground);
  }
  return {phases.begin(), phases.end()};
}

}  // namespace aerodt::engine::simulation
