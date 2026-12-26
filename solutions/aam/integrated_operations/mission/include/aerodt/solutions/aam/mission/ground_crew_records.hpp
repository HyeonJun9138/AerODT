#pragma once

// How a boarding schedule's record becomes the StairPlan of ground_crew.hpp: written once, for a Json value and for a dict of
// Python that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <string_view>

#include "aerodt/models/boarding_records.hpp"
#include "aerodt/solutions/aam/mission/ground_crew.hpp"

namespace aerodt::solutions::aam::mission::ground_crew_records {

// One that is missing, null or zero is `otherwise`.
template <typename Record>
[[nodiscard]] double RealOr(const Record& record, std::string_view name, double otherwise) {
  const auto found = record.Find(name);
  return found && found->Truthy() ? found->AsReal() : otherwise;
}

template <typename Record>
[[nodiscard]] StairPlan StairPlanOf(const Record& schedule) {
  StairPlan plan;
  const auto crew = schedule.Find("crew");
  if (!crew || !crew->Truthy()) return plan;
  const auto path = crew->Find("path");
  if (!path || !path->Truthy()) return plan;
  const auto place = models::boarding_records::PairOf<LonLat, Record>;
  plan.path = models::boarding_records::ListOf<LonLat>(*path, place);
  plan.marks_m = models::boarding_records::ListOf<double>(crew->At("distances_m"), models::boarding_records::RealOf<Record>);
  const auto face = crew->Find("face");
  plan.face = face && face->Truthy() ? place(*face) : plan.path.back();
  plan.walk_mps = RealOr(*crew, "walk_mps", plan.walk_mps);
  const auto alighting = schedule.Find("alighting");
  plan.alighting = alighting && alighting->Truthy();
  plan.wait_m = RealOr(*crew, "wait_m", 0.0);
  plan.hold_s = RealOr(*crew, "hold_s", 0.0);
  if (const auto duration = schedule.Find("duration_s")) plan.duration_s = duration->AsReal();
  if (const auto releases = schedule.Find("release_s"); releases && releases->Truthy()) {
    plan.last_release_s = releases->At(releases->Size() - 1).AsReal();
  }
  if (const auto routes = schedule.Find("passenger_routes"); routes && routes->Truthy()) {
    plan.last_sill_m = RealOr(routes->At(routes->Size() - 1), "sill_distance_m", 0.0);
  }
  plan.passengers_mps = RealOr(schedule, "walk_mps", plan.passengers_mps);
  const auto motion = schedule.Find("boarding_motion");
  if (const auto clear = schedule.Find("door_clear_s"); clear && !clear->IsNull() && motion && motion->Truthy()) {
    plan.door_clear_s = clear->AsReal();
  }
  return plan;
}

}  // namespace aerodt::solutions::aam::mission::ground_crew_records
