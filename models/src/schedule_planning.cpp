#include "aerodt/models/schedule_planning.hpp"

#include <algorithm>
#include <cstddef>
#include <iterator>

#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/refusal.hpp"

namespace aerodt::models {
namespace {

using foundation::records::Json;
using foundation::records::LooseReal;
using foundation::text::Refusal;

template <typename Record>
struct Member {
  std::string_view name;
  double Record::* value;
};

constexpr Member<PlanningValues> kValues[]{{"fato_headway_s", &PlanningValues::fato_headway_s},
                                           {"arrival_entry_headway_s", &PlanningValues::arrival_entry_headway_s},
                                           {"turnaround_recovery_s", &PlanningValues::turnaround_recovery_s},
                                           {"native_air_allowance_s", &PlanningValues::native_air_allowance_s}};
constexpr Member<PhaseFloors> kFloors[]{{"gate_out", &PhaseFloors::gate_out_s}, {"takeoff", &PhaseFloors::takeoff_s},
                                        {"climb", &PhaseFloors::climb_s},       {"descent", &PhaseFloors::descent_s},
                                        {"landing", &PhaseFloors::landing_s},   {"gate_in", &PhaseFloors::gate_in_s}};
constexpr Member<PhaseMeans> kMeans[]{{"gate_out", &PhaseMeans::gate_out_s}, {"takeoff", &PhaseMeans::takeoff_s},
                                      {"climb", &PhaseMeans::climb_s},       {"cruise", &PhaseMeans::cruise_s},
                                      {"descent", &PhaseMeans::descent_s},   {"landing", &PhaseMeans::landing_s},
                                      {"gate_in", &PhaseMeans::gate_in_s},   {"charge", &PhaseMeans::charge_s}};

[[nodiscard]] Refusal Refused(std::string_view group, std::string_view name, const char* reason) {
  return Refusal(std::string(group) + std::string(name) + reason);
}

[[nodiscard]] double SecondsOf(const Json& value, std::string_view group, std::string_view name) {
  const auto seconds = LooseReal(value);
  if (!seconds) throw Refused(group, name, ": 숫자가 필요합니다");
  if (!(0.0 <= *seconds && *seconds <= 3600.0)) throw Refused(group, name, ": 0~3600초 범위입니다");
  return *seconds;
}

template <typename Record, std::size_t count>
[[nodiscard]] Json::Record RecordOf(const Record& record, const Member<Record> (&members)[count]) {
  Json::Record result;
  for (const auto& [name, value] : members) result.Append(std::string(name), record.*value);
  return result;
}

}  // namespace

PlanningValues PlanningValues::FromRecord(const Json& request) {
  PlanningValues values;
  if (request.IsNull()) return values;
  if (!request.IsRecord()) throw Refusal("planning: JSON 객체가 필요합니다");
  for (const auto& [name, member] : kValues) {
    if (const Json* const given = request.Find(name)) values.*member = SecondsOf(*given, "", name);
  }
  if (const Json* const floors = request.Find("phase_floor_s")) {
    if (!floors->IsRecord()) throw Refusal("phase_floor_s: JSON 객체가 필요합니다");
    static constexpr std::string_view kGroup = "phase_floor_s.";
    for (const auto& [phase, given] : floors->AsRecord().Members()) {
      const auto floor =
          std::find_if(std::begin(kFloors), std::end(kFloors), [&](const auto& item) { return item.name == phase; });
      if (floor == std::end(kFloors)) throw Refused(kGroup, phase, ": 모르는 단계입니다");
      values.phase_floor.*(floor->value) = SecondsOf(given, kGroup, phase);
    }
  }
  return values;
}

Json PlanningValues::ToRecord() const {
  Json::Record record;
  record.Append("schema_version", kPlanningSchemaVersion);
  record.Append("calibration_id", kPlanningCalibration);
  record.Append("phase_mean_s", RecordOf(PhaseMeans(), kMeans));
  record.Append("phase_floor_s", RecordOf(phase_floor, kFloors));
  for (const auto& [name, value] : kValues) record.Append(std::string(name), this->*value);
  return record;
}

void ApplyPhaseFloors(LegOption& leg, const PlanningValues& planning) {
  const PhaseFloors& floor = planning.phase_floor;
  leg.gate_out_s = std::max(leg.gate_out_s, floor.gate_out_s);
  leg.takeoff_s = std::max(leg.takeoff_s, floor.takeoff_s);
  leg.climb_s = std::max(leg.climb_s, floor.climb_s);
  leg.descent_s = std::max(leg.descent_s, floor.descent_s);
  leg.landing_s = std::max(leg.landing_s, floor.landing_s);
  leg.gate_in_s = std::max(leg.gate_in_s, floor.gate_in_s);
  leg.airborne_reference_s = leg.climb_s + leg.cruise_s + leg.descent_s;
  leg.air_s = leg.airborne_reference_s + planning.native_air_allowance_s;
}

std::string SlotEvent::Key() const { return (kind == SlotKind::kArrivalEntry ? "entry:" : "fato:") + vertiport + ":" + node; }
std::string_view SlotEvent::KindText() const { return kind == SlotKind::kArrivalEntry ? "arrival_entry" : "fato"; }

std::vector<SlotEvent> SlotEventsOf(std::string_view origin, std::string_view destination, const LegOption& leg,
                                    const PlanningValues& planning) {
  std::vector<SlotEvent> events;
  events.reserve(3);
  if (!leg.from_fato.empty())
    events.push_back({SlotKind::kDeparturePad, std::string(origin), leg.from_fato, leg.gate_out_s, planning.fato_headway_s});
  if (!leg.to_fato.empty()) {
    events.push_back({SlotKind::kArrivalPad, std::string(destination), leg.to_fato,
                      leg.gate_out_s + leg.takeoff_s + leg.air_s + leg.landing_s, planning.fato_headway_s});
  }
  if (leg.route_path && leg.route_path->size() >= 2 && planning.arrival_entry_headway_s > 0.0) {
    // The penultimate network node is the last shared approach entry. Multiple origins and landing pads reserve this same
    // destination key.
    events.push_back({SlotKind::kArrivalEntry, std::string(destination), (*leg.route_path)[leg.route_path->size() - 2],
                      leg.gate_out_s + leg.takeoff_s + leg.air_s - leg.descent_s, planning.arrival_entry_headway_s});
  }
  return events;
}

}  // namespace aerodt::models
