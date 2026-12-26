#include "aerodt/solutions/aam/mission/operations_capture.hpp"

#include <array>
#include <string_view>
#include <utility>

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

// In the order of the stored document.
constexpr std::array<std::string_view, 24> kPlanMembers = {
    "flight_id",      "aircraft_id",     "seats",         "passengers",        "origin",
    "destination",    "origin_name",     "destination_name", "off_block_s",    "touchdown_s",
    "in_block_s",     "departure_stand", "arrival_stand", "departure_fato",    "arrival_fato",
    "status",         "lift_off_s",      "handoff_s",     "turnaround_s",      "block_seconds",
    "airborne_seconds", "planned_departure_wait_s", "planned_arrival_wait_s",  "demand_hour"};

const std::string& FirstNamed(const std::string& a, const std::string& b) { return a.empty() ? b : a; }

Json PadsOf(const std::vector<RunningDay::Pad>& pads) {
  Json::List list;
  list.reserve(pads.size());
  for (const RunningDay::Pad& pad : pads) {
    list.push_back(Json::Object({{"id", pad.id}, {"role", OrNull(pad.role)}}));
  }
  return Json(std::move(list));
}

}  // namespace

std::vector<SharedRecord> PlansOf(const models::DaySchedule& schedule) {
  std::vector<SharedRecord> plans;
  plans.reserve(schedule.flights.size());
  for (const auto& flight : schedule.flights) {
    const Json whole = flight->ToRecord();
    Json::Record row;
    for (const std::string_view name : kPlanMembers) row.Append(std::string(name), Said(whole.Find(name)));
    plans.push_back(std::make_shared<const Json>(std::move(row)));
  }
  return plans;
}

OperationsRecords RecordsOf(RunningDay now) {
  static const std::string kUnnamed = "비행계획";
  const models::DaySchedule& schedule = *now.schedule;
  OperationsRecords records;
  records.meta = Json::Record({{"scenario_id", now.scenario_id},
                               {"schedule_id", schedule.schedule_id},
                               {"name", FirstNamed(now.name, FirstNamed(schedule.name, kUnnamed))},
                               {"date", schedule.date},
                               {"state", now.state},
                               {"observed_s", now.time_s},
                               {"start_s", now.opens_s},
                               {"planned_end_s", now.closes_s},
                               {"engine", now.flight_models ? "native" : "rehearsal"},
                               {"problem_count", schedule.problem_count},
                               {"legacy", false}});
  records.plans = std::move(now.plans);
  records.events = std::move(now.events);
  records.planning_context = Said(schedule.others.Find("generation_summary"));

  Json::Record models, energy, active;
  for (const RunningDay::Aircraft& aircraft : now.aircraft) {
    if (aircraft.battery) {
      models.Set(aircraft.seat_class, *aircraft.battery->model);
      if (!aircraft.battery->flight_id.empty()) energy.Set(aircraft.battery->flight_id, *aircraft.battery->state);
    }
    if (!aircraft.flight_id.empty()) {
      active.Set(aircraft.flight_id,
                 Json::Object({{"hold_s", aircraft.hold_s}, {"phase", aircraft.phase}, {"failed", aircraft.failed}}));
    }
  }
  records.energy_models = Json(std::move(models));
  records.energy_current = Json(std::move(energy));
  records.active = Json(std::move(active));

  Json::Record fatos, facilities;
  for (const RunningDay::Vertiport& place : now.vertiports) {
    fatos.Set(place.id, PadsOf(place.pads));
    facilities.Set(place.id, FirstNamed(place.name, place.id));
  }
  records.fatos = Json(std::move(fatos));
  records.facilities = Json(std::move(facilities));
  return records;
}

}  // namespace aerodt::solutions::aam::mission
