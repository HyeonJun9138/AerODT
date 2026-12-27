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

// The legs of one climb, one cruise and one descent in the right-hand lane; nothing for a way of another shape.
[[nodiscard]] std::optional<models::AirLegs> LaneOf(const models::FlightPlan& plan, const PlannedAltitude& altitude_of,
                                                    const models::DeckPair& decks, double offset_m) {
  std::vector<const models::FlightLeg*> air;
  for (const models::FlightLeg& leg : plan.legs) {
    if (models::PlanStageOf(leg.stage).kind == models::LegKind::kAir) air.push_back(&leg);
  }
  if (air.size() != 3 || air[0]->stage != FlightStage::kClimb || air[1]->stage != FlightStage::kCruise ||
      air[2]->stage != FlightStage::kDescent) {
    return std::nullopt;
  }
  return models::RightLane({Places(*air[0], altitude_of), Places(*air[1], altitude_of), Places(*air[2], altitude_of)}, decks,
                           offset_m);
}

// The descent from the place where it leaves its lane, without the pad. The clearance may have lifted that place and put others
// behind it.
[[nodiscard]] std::vector<Geodetic> MergeOf(const std::vector<Geodetic>& descent, const Geodetic& lane_end) {
  const auto found = std::ranges::find_if(descent, [&](const Geodetic& point) {
    return point.latitude_deg == lane_end.latitude_deg && point.longitude_deg == lane_end.longitude_deg;
  });
  return found != descent.end() ? std::vector<Geodetic>(found, descent.end() - 1) : std::vector<Geodetic>();
}

}  // namespace

PhaseList ProjectedPhases(const models::FlightPlan& plan, const models::ResolvedAirPath* supplied,
                          const PlannedAltitude& altitude_of, const DeckAltitude& deck_at, const RouteClearance* clearance,
                          const std::optional<models::DeckPair>& decks) {
  const std::optional<models::AirLegs> lane =
      decks ? LaneOf(plan, altitude_of, *decks, MinOf(models::kRightOffsetM, NarrowestCorridor(supplied) / 4)) : std::nullopt;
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
      points = lane ? lane->cruise : models::RightCruise(points, *detail.right_offset_m);
    } else if (lane && leg.stage == FlightStage::kClimb) {
      points = lane->climb;
    } else if (lane && leg.stage == FlightStage::kDescent) {
      points = lane->descent;
      detail.lane_merge = {points[points.size() - 2]};
    }
    detail.supplied_waypoints = leg.waypoints;
    detail.taxi_nodes = leg.taxi ? leg.taxi->route.nodes : std::vector<std::string>();
    // Where the rotors point through this stage, so a flight nobody is measuring still reports the mode it is being flown in.
    const models::StageTilt tilt = models::TiltOf(leg.stage);
    detail.tilt_deg = {tilt.start_deg, tilt.end_deg};
    if (leg.taxi) {
      detail.ground_motion = leg.taxi->motion;
      // The centreline as well: whoever has to begin somewhere else rounds its corners once, and not those of the drawn way
      // again.
      std::vector<Geodetic> centreline = leg.taxi->route.points;
      for (Geodetic& point : centreline) point.altitude_m = 0.0;
      detail.taxi_waypoints = std::move(centreline);
    }
    phases.push_back(std::make_shared<Phase>(models::NameOf(leg.stage), leg.name, std::move(points), leg.duration_s,
                                             leg.speed_mps, std::move(detail)));
  }
  if (clearance) {
    const PadGround pad_ground{deck_at(plan.departure.vertiport) - plan.departure.deck_height_m,
                               deck_at(plan.arrival.vertiport) - plan.arrival.deck_height_m};
    clearance->Protect(phases, (pad_ground.takeoff_m + pad_ground.landing_m) / 2.0, pad_ground);
    for (const std::shared_ptr<Phase>& phase : phases) {
      if (!phase->detail.lane_merge.empty()) phase->detail.lane_merge = MergeOf(phase->points, phase->detail.lane_merge.front());
    }
  }
  return {phases.begin(), phases.end()};
}

}  // namespace aerodt::engine::simulation
