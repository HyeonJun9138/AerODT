#include "aerodt/solutions/aam/mission/operations_day.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <unordered_map>
#include <utility>

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::MissingField;
using foundation::records::Number;

// Finds the members a row asks for in one walk over the record. The names are listed by length, so that most names nobody
// asks for are passed over without looking at a letter.
template <typename Members, std::size_t kCount>
class MemberNames {
 public:
  using Place = const Json* Members::*;

  constexpr explicit MemberNames(const std::array<std::pair<std::string_view, Place>, kCount>& names) : names_(names) {
    for (std::size_t length = 0; length < first_.size(); ++length) {
      std::size_t at = 0;
      while (at < kCount && names_[at].first.size() < length) ++at;
      first_[length] = at;
    }
  }
  constexpr bool ByLength() const {
    return std::is_sorted(names_.begin(), names_.end(),
                          [](const auto& a, const auto& b) { return a.first.size() < b.first.size(); });
  }
  void Read(const Json& record, Members& members) const {
    for (const auto& [name, value] : record.AsRecord().Members()) {
      if (name.size() + 1 >= first_.size()) continue;
      for (std::size_t at = first_[name.size()]; at < first_[name.size() + 1]; ++at) {
        if (names_[at].first != name) continue;
        members.*(names_[at].second) = &value;
        break;
      }
    }
  }

 private:
  std::array<std::pair<std::string_view, Place>, kCount> names_;
  std::array<std::size_t, 20> first_{};  // the first name of this length or longer
};

using Plan = PlannedSortie::Members;
constexpr MemberNames<Plan, 17> kPlanMembers({{{"seats", &Plan::seats},
                                               {"origin", &Plan::origin},
                                               {"manual", &Plan::manual},
                                               {"flight_id", &Plan::flight_id},
                                               {"passengers", &Plan::passengers},
                                               {"in_block_s", &Plan::in_block_s},
                                               {"aircraft_id", &Plan::aircraft_id},
                                               {"destination", &Plan::destination},
                                               {"origin_name", &Plan::origin_name},
                                               {"off_block_s", &Plan::off_block_s},
                                               {"touchdown_s", &Plan::touchdown_s},
                                               {"arrival_fato", &Plan::arrival_fato},
                                               {"turnaround_s", &Plan::turnaround_s},
                                               {"arrival_stand", &Plan::arrival_stand},
                                               {"departure_fato", &Plan::departure_fato},
                                               {"departure_stand", &Plan::departure_stand},
                                               {"destination_name", &Plan::destination_name}}});
static_assert(kPlanMembers.ByLength());

using Event = RecordedEvent::Members;
constexpr MemberNames<Event, 20> kEventMembers({{{"kind", &Event::kind},
                                                 {"node", &Event::node},
                                                 {"fato", &Event::fato},
                                                 {"stand", &Event::stand},
                                                 {"time_s", &Event::time_s},
                                                 {"reason", &Event::reason},
                                                 {"action", &Event::action},
                                                 {"energy", &Event::energy},
                                                 {"hold_s", &Event::hold_s},
                                                 {"manual", &Event::manual},
                                                 {"source", &Event::source},
                                                 {"outcome", &Event::outcome},
                                                 {"seconds", &Event::seconds},
                                                 {"blockers", &Event::blockers},
                                                 {"sequence", &Event::sequence},
                                                 {"flight_id", &Event::flight_id},
                                                 {"vertiport", &Event::vertiport},
                                                 {"arrival_fato", &Event::arrival_fato},
                                                 {"departure_fato", &Event::departure_fato},
                                                 {"event_sequence", &Event::event_sequence}}});
static_assert(kEventMembers.ByLength());

constexpr std::array<std::pair<std::string_view, EventKind>, kEventKinds - 1> kKindNames{{
    {"psu_decision", EventKind::kPsuDecision},
    {"off_block", EventKind::kOffBlock},
    {"takeoff", EventKind::kTakeoff},
    {"touchdown", EventKind::kTouchdown},
    {"in_block", EventKind::kInBlock},
    {"hold", EventKind::kHold},
    {"hold_released", EventKind::kHoldReleased},
    {"ground_decision", EventKind::kGroundDecision},
    {"arrival_request", EventKind::kArrivalRequest},
    {"cancelled", EventKind::kCancelled},
    {"pilot_failed", EventKind::kPilotFailed},
    {"battery_low", EventKind::kBatteryLow},
    {"battery_critical", EventKind::kBatteryCritical},
    {"battery_depleted", EventKind::kBatteryDepleted},
}};

[[nodiscard]] EventKind KindOf(const Json* name) {
  if (!name || !name->IsText()) return EventKind::kOther;
  const std::string_view text = name->AsText();
  for (const auto& [known, kind] : kKindNames) {
    if (known == text) return kind;
  }
  return EventKind::kOther;
}

[[nodiscard]] std::string_view NeededText(const Json* value, const char* name) {
  if (!value) throw MissingField(name);
  if (!value->IsText()) throw WrongKind(std::string("the ") + name + " of a flight has to be a text");
  return value->AsText();
}

// A list or an object cannot stand for one thing among others.
[[nodiscard]] bool Composite(const Json* value) { return value && (value->IsList() || value->IsRecord()); }

}  // namespace

std::string_view NameOf(EventKind kind) {
  for (const auto& [name, known] : kKindNames) {
    if (known == kind) return name;
  }
  return {};
}

std::optional<Number> FiniteNumber(const Json* value) {
  if (!value || !value->IsNumber()) return std::nullopt;
  const Number number = value->AsNumber();
  return std::isfinite(number.Real()) ? std::optional(number) : std::nullopt;
}

const Json::Record& RecordOf(const Json& value, const char* what) {
  if (!value.IsRecord()) throw WrongKind(std::string(what) + " has to be an object");
  return value.AsRecord();
}

const Json::List& ListOf(const Json& value, const char* what) {
  if (!value.IsList()) throw WrongKind(std::string(what) + " has to be a list");
  return value.AsList();
}

bool Same(const Json* a, const Json* b) {
  if (a == b) return !a || *a == *a;  // not a number is not even like itself
  if (!a || !b) return (a ? a : b)->IsNull();
  return *a == *b;
}

std::size_t MemberHash::operator()(const Json* value) const {
  if (!value || value->IsNull()) return 0;
  if (value->IsText()) return std::hash<std::string_view>{}(value->AsText());
  if (Composite(value)) throw WrongKind("nothing is found by a list or an object");
  return std::hash<double>{}(value->AsReal());
}

Json OperationsRecords::ToRecord() const {
  const auto all = [](const std::vector<SharedRecord>& records) {
    Json::List list;
    list.reserve(records.size());
    for (const SharedRecord& record : records) list.push_back(*record);
    return Json(std::move(list));
  };
  return Json::Object({{"schema_version", 1},
                       {"meta", meta},
                       {"plans", all(plans)},
                       {"planning_context", planning_context},
                       {"events", all(events)},
                       {"energy_models", energy_models},
                       {"energy_current", energy_current},
                       {"active", active},
                       {"fatos", fatos},
                       {"facilities", facilities}});
}

PlannedSortie PlannedSortie::FromRecord(SharedRecord record) {
  if (!record->IsRecord()) throw WrongKind("a flight of the plan has to be an object");
  PlannedSortie sortie;
  kPlanMembers.Read(*record, sortie.raw);
  sortie.record = std::move(record);
  sortie.flight_id = NeededText(sortie.raw.flight_id, "flight_id");
  sortie.origin = NeededText(sortie.raw.origin, "origin");
  sortie.destination = NeededText(sortie.raw.destination, "destination");
  sortie.aircraft_id = NeededText(sortie.raw.aircraft_id, "aircraft_id");
  sortie.off_block_s = FiniteNumber(sortie.raw.off_block_s);
  sortie.touchdown_s = FiniteNumber(sortie.raw.touchdown_s);
  sortie.in_block_s = FiniteNumber(sortie.raw.in_block_s);
  sortie.turnaround_s = FiniteNumber(sortie.raw.turnaround_s);
  return sortie;
}

RecordedEvent RecordedEvent::FromRecord(SharedRecord record) {
  RecordedEvent event;
  if (record->IsRecord()) kEventMembers.Read(*record, event.raw);
  event.record = std::move(record);
  event.kind = KindOf(event.raw.kind);
  event.time_s = FiniteNumber(event.raw.time_s);
  return event;
}

OperationsDay::OperationsDay(OperationsRecords records) : records_(std::move(records)) {
  flight_of_.reserve(records_.plans.size());
  plans_.reserve(records_.plans.size());
  flights_.reserve(records_.plans.size());
  for (const SharedRecord& record : records_.plans) {
    PlannedSortie& sortie = plans_.emplace_back(PlannedSortie::FromRecord(record));
    const auto [place, is_new] = flight_of_.emplace(sortie.flight_id, static_cast<std::uint32_t>(flights_.size()));
    sortie.flight = place->second;
    if (is_new) {
      flights_.push_back(&sortie);
    } else {
      flights_[sortie.flight] = &sortie;
    }
  }

  events_.reserve(records_.events.size());
  first_of_.assign(flights_.size() + 1, 0);
  std::int64_t last_number = 0;
  for (const SharedRecord& record : records_.events) {
    RecordedEvent& event = events_.emplace_back(RecordedEvent::FromRecord(record));
    const Json* const number = event.raw.event_sequence;
    if (number && number->IsInteger() && number->AsInteger() > last_number) {
      last_number = number->AsInteger();
    } else {
      numbered_in_order_ = false;
    }
    if (!record->IsRecord() || Composite(event.raw.flight_id) || Composite(event.raw.kind) ||
        (Composite(number) && number->Truthy()))
      unreadable_.push_back(&event);
    if (!event.raw.flight_id || !event.raw.flight_id->IsText()) continue;
    const auto flight = Find(event.raw.flight_id->AsText());
    if (!flight) continue;
    event.flight = *flight;
    if (event.time_s) ++first_of_[event.flight + 1];
  }

  for (std::size_t flight = 0; flight < flights_.size(); ++flight) first_of_[flight + 1] += first_of_[flight];
  timeline_.resize(first_of_.back());
  std::vector<std::size_t> next(first_of_.begin(), first_of_.end() - 1);
  for (const RecordedEvent& event : events_) {
    if (event.flight != RecordedEvent::kNoFlight && event.time_s) timeline_[next[event.flight]++] = &event;
  }
  const auto earlier = [](const RecordedEvent* a, const RecordedEvent* b) { return a->time_s->Real() < b->time_s->Real(); };
  for (std::size_t flight = 0; flight < flights_.size(); ++flight) {
    const auto begin = timeline_.begin() + static_cast<std::ptrdiff_t>(first_of_[flight]);
    const auto end = timeline_.begin() + static_cast<std::ptrdiff_t>(first_of_[flight + 1]);
    if (!std::is_sorted(begin, end, earlier)) std::stable_sort(begin, end, earlier);
  }
}

std::optional<std::uint32_t> OperationsDay::Find(std::string_view flight_id) const {
  const auto place = flight_of_.find(flight_id);
  return place == flight_of_.end() ? std::nullopt : std::optional(place->second);
}

}  // namespace aerodt::solutions::aam::mission
