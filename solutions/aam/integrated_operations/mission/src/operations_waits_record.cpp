// The waits as the records a browser gets.
#include <initializer_list>
#include <utility>

#include "aerodt/solutions/aam/mission/operations_waits.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;

constexpr std::array<std::string_view, kWaitCauses> kCauseNames{
    "airborne_hold", "arrival_stand",       "charging",           "destination_admission", "ground_conflict",
    "pad_occupancy", "slot_sequence",       "terminal_protection", "traffic_separation",    "unknown"};

[[nodiscard]] std::string_view NameOf(WaitInterval::Phase phase) {
  switch (phase) {
    case WaitInterval::Phase::kPredeparture: return "predeparture";
    case WaitInterval::Phase::kDepartureGround: return "departure_ground";
    case WaitInterval::Phase::kAirborne: return "airborne";
    case WaitInterval::Phase::kArrivalGround: return "arrival_ground";
  }
  return "";
}

[[nodiscard]] std::string_view NameOf(WaitInterval::Attribution attribution) {
  switch (attribution) {
    case WaitInterval::Attribution::kRecorded: return "recorded";
    case WaitInterval::Attribution::kLastInstruction: return "last_instruction";
    case WaitInterval::Attribution::kMixed: return "mixed";
  }
  return "";
}

[[nodiscard]] std::string_view NameOf(WaitInterval::End end) {
  switch (end) {
    case WaitInterval::End::kTransition: return "transition";
    case WaitInterval::End::kRecordedDuration: return "recorded_duration";
    case WaitInterval::End::kReleased: return "released";
    case WaitInterval::End::kCancelled: return "cancelled";
    case WaitInterval::End::kPilotFailed: return "pilot_failed";
    case WaitInterval::End::kOffBlock: return "off_block";
    case WaitInterval::End::kTakeoff: return "takeoff";
    case WaitInterval::End::kTouchdown: return "touchdown";
    case WaitInterval::End::kInBlock: return "in_block";
    case WaitInterval::End::kObservedCutoff: return "observed_cutoff";
  }
  return "";
}

template <typename Item, typename Convert>
[[nodiscard]] Json ListFrom(const std::vector<Item>& items, const Convert& convert) {
  Json::List list;
  list.reserve(items.size());
  for (const Item& item : items) list.push_back(convert(item));
  return Json(std::move(list));
}

}  // namespace

std::string_view NameOf(WaitCause cause) { return kCauseNames[static_cast<std::size_t>(cause)]; }

Json WaitCauses::ToRecord() const {
  Json::List names;
  for (std::size_t cause = 0; cause < kWaitCauses; ++cause) {
    if (Contains(static_cast<WaitCause>(cause))) names.push_back(kCauseNames[cause]);
  }
  return Json(std::move(names));
}

Json EvidenceOf(const RecordedEvent& event) {
  const auto& raw = event.raw;
  Json::Record record;
  for (const auto& [name, value] : std::initializer_list<std::pair<const char*, const Json*>>{
           {"event_sequence", raw.event_sequence}, {"kind", raw.kind}, {"time_s", raw.time_s}, {"flight_id", raw.flight_id},
           {"node", raw.node}, {"outcome", raw.outcome}, {"reason", raw.reason}}) {
    if (value && !value->IsNull()) record.Append(name, *value);
  }
  return Json(std::move(record));
}

Json FactsQuality::ToRecord() const {
  Json by_code = Json::Object();
  for (const auto& [code, count] : counts) by_code.Set(std::string(code), count);
  return Json::Object({
      {"counts", std::move(by_code)},
      {"issues", ListFrom(issues,
                          [](const Issue& issue) {
                            return Json::Object(
                                {{"code", issue.code},
                                 {"flight_ids", ListFrom(issue.flight_ids, [](const std::string& id) { return Json(id); })}});
                          })},
      {"affected_flights", ListFrom(affected_flights, [](std::string_view id) { return Json(id); })},
      {"legacy", legacy},
      {"evidence_scope", "recorded_instructions_not_physical_occupancy"},
  });
}

Json WaitInterval::ToRecord() const {
  return Json::Object({{"start_s", start_s},
                       {"end_s", end_s},
                       {"domain", NameOf(phase)},
                       {"causes", causes.ToRecord()},
                       {"attribution", NameOf(attribution)},
                       {"end_kind", NameOf(end)},
                       {"evidence", ListFrom(evidence, [](const RecordedEvent* event) { return EvidenceOf(*event); })}});
}

Json TerminalWait::ToRecord() const {
  return Json::Object({{"vertiport", Said(refusal->raw.vertiport)},
                       {"fato", Said(refusal->raw.fato)},
                       {"operation", operation},
                       {"wait_s", wait_s},
                       {"ongoing", ongoing}});
}

Json SortieWaits::ToRecord() const {
  return Json::Object({{"flight_id", plan->flight_id},
                       {"aircraft_id", plan->aircraft_id},
                       {"origin", plan->origin},
                       {"destination", plan->destination},
                       {"intervals", ListFrom(intervals, [](const WaitInterval& interval) { return interval.ToRecord(); })},
                       {"total_s", total_s},
                       {"completed_s", completed_s},
                       {"ongoing_s", ongoing_s},
                       {"legacy_terminal", ListFrom(terminal_waits, [](const TerminalWait& wait) { return wait.ToRecord(); })},
                       {"quality", Json(Json::List(orphan_releases, Json("orphan_release")))},
                       {"evidence_uncertain", evidence_uncertain}});
}

Json WaitSummary::ToRecord() const {
  return Json::Object({
      {"wait_summary", Json::Object({{"total_s", total_s},
                                     {"completed_s", completed_s},
                                     {"ongoing_s", ongoing_s},
                                     {"affected_sorties", affected_sorties},
                                     {"affected_aircraft", affected_aircraft},
                                     {"ongoing_sorties", ongoing_sorties},
                                     {"observed", observed.ToRecord(true)},
                                     {"completed", completed.ToRecord(true)}})},
      {"cause_rows", ListFrom(causes, [](const Cause& cause) {
         return Json::Object({{"code", cause.code}, {"total_s", foundation::numeric::RoundToDigits(cause.total_s, 1)}});
       })},
      {"fato_rows", ListFrom(pads, [](const Pad& pad) {
         return Json::Object({{"vertiport", Said(pad.refusal->raw.vertiport)},
                              {"fato", Said(pad.refusal->raw.fato)},
                              {"operation", pad.operation},
                              {"total_s", pad.total_s},
                              {"affected_sorties", pad.affected_sorties},
                              {"affected_aircraft", pad.affected_aircraft},
                              {"ongoing_sorties", pad.ongoing_sorties},
                              {"observed", pad.observed.ToRecord(true)},
                              {"completed", pad.completed.ToRecord(true)}});
       })},
  });
}

}  // namespace aerodt::solutions::aam::mission
