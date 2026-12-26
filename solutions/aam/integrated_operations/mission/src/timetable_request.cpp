#include "aerodt/solutions/aam/mission/timetable_request.hpp"

#include <algorithm>
#include <cmath>
#include <random>
#include <utility>

#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/timetable_capacity.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::LooseReal;
using foundation::records::LooseText;
using foundation::records::LooseTextOf;
using foundation::records::OrNull;
using models::DemandRelease;
using models::SearchObjective;

// Every whole number up to here is one in a page too.
constexpr std::int64_t kMostTrips = 9007199254740991;
constexpr std::int64_t kMostSeed = 2147483647;
constexpr std::string_view kMixedFleet = "aam_mix";

const Json kNothing;

[[nodiscard]] const Json& MemberOf(const Json& record, std::string_view name) {
  const Json* const found = record.IsRecord() ? record.Find(name) : nullptr;
  return found ? *found : kNothing;
}

// The member when it is a record, else an empty one.
[[nodiscard]] Json RecordIn(const Json& record, std::string_view name) {
  const Json& found = MemberOf(record, name);
  return found.IsRecord() ? found : Json::Object();
}

[[nodiscard]] Json::List ListIn(const Json& record, std::string_view name) {
  const Json& found = MemberOf(record, name);
  return found.IsList() ? found.AsList() : Json::List();
}

[[nodiscard]] bool Says(const Json& value, std::string_view text) { return value.IsText() && value.AsText() == text; }

// One of the texts a field may have; the fallback when the field is not there. Nothing for anything else.
template <typename Choice, std::size_t kCount>
[[nodiscard]] std::optional<Choice> ChoiceIn(const Json& record, std::string_view name, const Choice (&choices)[kCount],
                                             Choice fallback) {
  const Json* const given = record.Find(name);
  if (!given) return fallback;
  for (const Choice choice : choices) {
    if (Says(*given, TextOf(choice))) return choice;
  }
  return std::nullopt;
}

constexpr DemandMode kModes[]{DemandMode::kDirect, DemandMode::kBaseline, DemandMode::kWindow, DemandMode::kCapacity};
constexpr OdTiming kTimings[]{OdTiming::kProportional, OdTiming::kCompare};
constexpr SearchObjective kObjectives[]{SearchObjective::kPassengers, SearchObjective::kMaxFlights};
constexpr DemandRelease kReleases[]{DemandRelease::kSpread, DemandRelease::kHourStart};

// Digits only, no sign. A number too large for any clock is the largest there is.
[[nodiscard]] std::optional<std::int64_t> DigitsOf(std::string_view text) {
  if (text.empty()) return std::nullopt;
  std::int64_t value = 0;
  for (std::size_t at = 0; at < text.size();) {
    const int digit = foundation::text::DigitValue(foundation::text::NextCharacter(text, at));
    if (digit < 0) return std::nullopt;
    value = std::min<std::int64_t>(value * 10 + digit, kMostSeed);
  }
  return value;
}

[[nodiscard]] std::int64_t ClockMinutes(const Json& operating, std::string_view name) {
  const std::string field = "operating." + std::string(name);
  const std::string given = LooseTextOf(operating, name);
  const std::string_view text = foundation::text::Stripped(given);
  const std::size_t colon = text.find(':');
  const auto hours = colon == std::string_view::npos ? std::nullopt : DigitsOf(text.substr(0, colon));
  const auto minutes = colon == std::string_view::npos ? std::nullopt : DigitsOf(text.substr(colon + 1));
  if (!hours || !minutes) throw GenerationRefused("운영 시각은 HH:MM 형식이어야 합니다", field);
  if (*hours > 23 || *minutes > 59) throw GenerationRefused("운영 시각 범위를 벗어났습니다", field);
  return *hours * 60 + *minutes;
}

// `float(value or 0.0)`
[[nodiscard]] double ShareIn(const Json& row, std::string_view name) {
  const Json& given = MemberOf(row, name);
  if (!given.Truthy()) return 0.0;
  const auto share = LooseReal(given);
  if (share) return *share;
  if (given.IsText())
    throw std::invalid_argument("could not convert string to float: " + foundation::text::Quoted(given.AsText()));
  throw std::invalid_argument(std::string(name) + ": number expected");
}

void ReadDemand(const Json& sent, TimetableRequest& request) {
  const Json demand = RecordIn(sent, "demand");
  const auto mode = ChoiceIn(demand, "mode", kModes, DemandMode::kDirect);
  const auto objective = ChoiceIn(demand, "objective", kObjectives, SearchObjective::kPassengers);
  if (!objective) throw GenerationRefused("편성 목표를 확인하세요", "demand.objective");
  if (!mode) throw GenerationRefused("수요 입력 방식을 확인하세요", "demand.mode");
  request.objective = *objective;
  request.demand_mode = *mode;
  if (*mode == DemandMode::kCapacity) {
    const Json& given = MemberOf(demand, "capacity_pct");
    const std::int64_t percent = given.IsInteger() ? given.AsInteger() : 0;
    try {
      models::CheckCapacityPercent(percent);
    } catch (const std::invalid_argument& refusal) {
      throw GenerationRefused(refusal.what(), "demand.capacity_pct");
    }
    request.capacity_pct = percent;
  } else {
    const std::string field = *mode == DemandMode::kWindow ? "window_trips" : "daily_trips";
    const Json& trips = MemberOf(demand, field);
    if (!trips.IsInteger() || trips.AsInteger() < 1 || trips.AsInteger() > kMostTrips)
      throw GenerationRefused("수요는 1명 이상의 정수로 입력하세요", "demand." + field);
    request.daily_trips = trips.AsInteger();
  }
  const auto timing =
      ChoiceIn(demand, "od_timing", kTimings, *mode == DemandMode::kWindow ? OdTiming::kCompare : OdTiming::kProportional);
  if (!timing) throw GenerationRefused("구간별 시간 배정 방식을 확인하세요", "demand.od_timing");
  request.od_timing = *timing;
  for (const Json& row : ListIn(RecordIn(demand, "distribution"), "vertiports")) {
    if (!row.IsRecord()) continue;
    request.weights.push_back({.vertiport = LooseText(MemberOf(row, "vertiport")),
                               .departure_share = ShareIn(row, "departure_share"),
                               .arrival_share = ShareIn(row, "arrival_share")});
  }
  if (request.weights.empty()) throw GenerationRefused("수요 분배 비율이 없습니다", "demand.distribution");
  const auto usable = [](double share) { return std::isfinite(share) && share >= 0.0; };
  const bool all_usable = std::ranges::all_of(request.weights, [&](const models::DeckShare& row) {
    return usable(row.departure_share) && usable(row.arrival_share);
  });
  const bool joined = std::ranges::any_of(request.weights, [&](const models::DeckShare& from) {
    return std::ranges::any_of(request.weights, [&](const models::DeckShare& to) {
      return from.departure_share > 0.0 && to.arrival_share > 0.0 && from.vertiport != to.vertiport;
    });
  });
  if (!all_usable || !joined)
    throw GenerationRefused("서로 다른 출발지와 도착지에 유효한 수요 비율이 필요합니다", "demand.distribution");
}

[[nodiscard]] std::int64_t SeedOf(const Json& sent, const std::function<std::int64_t()>& draw_seed) {
  const Json seed = RecordIn(sent, "seed");
  if (!Says(MemberOf(seed, "mode"), "fixed")) return draw_seed();
  const Json& value = MemberOf(seed, "value");
  if (!value.IsInteger() || value.AsInteger() < 1) throw GenerationRefused("시드는 1 이상의 정수여야 합니다", "seed.value");
  return value.AsInteger();
}

// 2, 4 or 6, as a number or as a text; nothing for a field left empty.
[[nodiscard]] std::optional<std::int64_t> ManualSeats(const Json& given) {
  if (given.IsNull() || Says(given, "")) return std::nullopt;
  for (const int seats : {2, 4, 6}) {
    if (given.IsNumber() ? given.AsReal() == seats : Says(given, std::to_string(seats))) return seats;
  }
  throw GenerationRefused("수동 기체는 2, 4, 6인승을 선택하세요", "manual.seats");
}

[[nodiscard]] std::optional<models::ManualPreference> ManualOf(const Json& sent, const std::vector<std::string>& scope) {
  const Json& manual = MemberOf(sent, "manual");
  if (!manual.Truthy()) return std::nullopt;
  if (!manual.IsRecord()) throw GenerationRefused("수동 배정 조건이 올바르지 않습니다", "manual");
  if (const Json& want = MemberOf(manual, "want"); !want.IsBool() || !want.AsBool()) return std::nullopt;
  models::ManualPreference preference;
  preference.seats = ManualSeats(MemberOf(manual, "seats"));
  if (const Json& origin = MemberOf(manual, "vertiport"); origin.Truthy()) {
    if (!origin.IsText() || std::ranges::find(scope, origin.AsText()) == scope.end())
      throw GenerationRefused("수동 출발지를 선택한 범위에 포함하세요", "manual.vertiport");
    preference.vertiport = origin.AsText();
  }
  return preference;
}

// `int(counts.get(name) or 0)`, and none for less than none.
[[nodiscard]] std::int64_t CountIn(const Json& counts, std::string_view name) {
  const Json& given = MemberOf(counts, name);
  if (!given.Truthy()) return 0;
  if (given.IsText()) {
    if (const auto whole = foundation::text::WholeNumberIn(given.AsText())) return std::max<std::int64_t>(0, *whole);
    throw std::invalid_argument("invalid literal for int() with base 10: " + foundation::text::Quoted(given.AsText()));
  }
  return std::max<std::int64_t>(0, given.IsReal() ? static_cast<std::int64_t>(given.AsReal()) : given.AsInteger());
}

template <typename Choice, std::size_t kCount>
[[nodiscard]] Choice KeptChoice(const Json& record, std::string_view name, const Choice (&choices)[kCount], Choice fallback) {
  const auto choice = ChoiceIn(record, name, choices, fallback);
  if (!choice) throw std::invalid_argument(std::string(name) + ": unknown choice");
  return *choice;
}

}  // namespace

std::string_view TextOf(DemandMode mode) {
  switch (mode) {
    case DemandMode::kDirect: return "direct";
    case DemandMode::kBaseline: return "baseline";
    case DemandMode::kWindow: return "window";
    case DemandMode::kCapacity: return "capacity";
  }
  throw std::logic_error("unknown demand mode");
}

std::string_view TextOf(OdTiming timing) { return timing == OdTiming::kCompare ? "compare" : "proportional"; }

std::int64_t DrawSeed() {
  std::random_device system;
  return std::uniform_int_distribution<std::int64_t>(1, kMostSeed)(system);
}

DeckFleet DeckFleet::FromRecord(const Json& record) {
  const Json counts = RecordIn(record, "aircraft_by_class");
  return {.vertiport = LooseTextOf(record, "vertiport"),
          .two_seats = CountIn(counts, "seat2"),
          .four_seats = CountIn(counts, "seat4"),
          .six_seats = CountIn(counts, "seat6"),
          .record = record};
}

TimetableRequest TimetableRequest::Validated(const Json& sent, const std::function<std::int64_t()>& draw_seed) {
  if (!sent.IsRecord()) throw GenerationRefused("요청 본문이 올바르지 않습니다", "request");
  TimetableRequest request;
  for (const Json& id : ListIn(sent, "vertiports")) request.vertiports.push_back(LooseText(id));
  if (request.vertiports.size() < 2) throw GenerationRefused("버티포트를 2곳 이상 선택하세요", "vertiports");
  for (const Json& pair : ListIn(sent, "pairs")) {
    if (pair.IsRecord()) request.pairs.push_back({LooseText(MemberOf(pair, "from")), LooseText(MemberOf(pair, "to"))});
  }
  if (request.pairs.empty()) throw GenerationRefused("연결된 버티포트 쌍이 없습니다", "pairs");
  ReadDemand(sent, request);
  const Json operating = RecordIn(sent, "operating");
  request.start_minutes = ClockMinutes(operating, "start");
  request.end_minutes = ClockMinutes(operating, "end");
  if (request.start_minutes == request.end_minutes)
    throw GenerationRefused("운영 시작과 종료 시각이 같습니다", "operating.end");
  request.seed = SeedOf(sent, draw_seed);
  std::vector<Json> fleet;
  for (const Json& row : ListIn(sent, "fleet")) {
    if (row.IsRecord()) fleet.push_back(row);
  }
  if (fleet.empty()) throw GenerationRefused("배치된 기체가 없습니다", "fleet");
  const Json& policy = MemberOf(sent, "fleet_policy");
  if (!policy.IsNull() && !Says(policy, kMixedFleet)) throw GenerationRefused("기체 편성 방식을 확인하세요", "fleet_policy");
  request.mixed_fleet = !policy.IsNull();
  const Json& review = MemberOf(sent, "review_only");
  request.review_only = review.IsBool() && review.AsBool();
  const auto release =
      ChoiceIn(sent, "demand_release", kReleases, request.review_only ? DemandRelease::kSpread : DemandRelease::kHourStart);
  if (!release) throw GenerationRefused("시간대 내 수요 배분 방식을 확인하세요", "demand_release");
  request.release = *release;
  try {
    request.planning = models::PlanningValues::FromRecord(MemberOf(sent, "planning"));
  } catch (const foundation::text::Refusal& refusal) {
    throw GenerationRefused(refusal.Words(), "planning");
  }
  request.manual = ManualOf(sent, request.vertiports);
  request.scenario_date = LooseTextOf(sent, "scenario_date");
  for (const Json& row : fleet) request.fleet.push_back(DeckFleet::FromRecord(row));
  return request;
}

TimetableRequest TimetableRequest::FromRecord(const Json& record) {
  TimetableRequest request;
  for (const Json& id : ListIn(record, "vertiports")) request.vertiports.push_back(LooseText(id));
  for (const Json& pair : ListIn(record, "pairs"))
    request.pairs.push_back({pair.At("from").AsText(), pair.At("to").AsText()});
  if (const Json& trips = MemberOf(record, "daily_trips"); !trips.IsNull())
    request.daily_trips = trips.IsReal() ? static_cast<std::int64_t>(trips.AsReal()) : trips.AsInteger();
  for (const Json& row : ListIn(record, "weights")) {
    request.weights.push_back(
        {row.At("vertiport").AsText(), row.At("departure_share").AsReal(), row.At("arrival_share").AsReal()});
  }
  request.demand_mode = KeptChoice(record, "demand_mode", kModes, request.demand_mode);
  request.capacity_pct = record.IntegerIf("capacity_pct");
  request.od_timing = KeptChoice(record, "od_timing", kTimings, request.od_timing);
  request.objective = KeptChoice(record, "objective", kObjectives, request.objective);
  request.start_minutes = record.IntegerOr("start_minutes", 0);
  request.end_minutes = record.IntegerOr("end_minutes", 0);
  request.seed = record.IntegerOr("seed", 0);
  for (const Json& row : ListIn(record, "fleet")) request.fleet.push_back(DeckFleet::FromRecord(row));
  request.mixed_fleet = Says(MemberOf(record, "fleet_policy"), kMixedFleet);
  request.scenario_date = LooseTextOf(record, "scenario_date");
  request.planning = models::PlanningValues::FromRecord(MemberOf(record, "planning"));
  if (const Json& manual = MemberOf(record, "manual_preference"); manual.Truthy())
    request.manual = models::ManualPreference{manual.IntegerIf("seats"), manual.TextIf("vertiport")};
  request.review_only = MemberOf(record, "review_only").Truthy();
  request.release = KeptChoice(record, "demand_release", kReleases, request.release);
  return request;
}

Json TimetableRequest::ToRecord() const {
  Json::List pair_records;
  for (const models::DeckLeg& pair : pairs) pair_records.push_back(Json::Record{{"from", pair.from}, {"to", pair.to}});
  Json::List weight_records;
  for (const models::DeckShare& row : weights) {
    weight_records.push_back(Json::Record{{"vertiport", row.vertiport},
                                          {"departure_share", row.departure_share},
                                          {"arrival_share", row.arrival_share}});
  }
  Json::List fleet_records;
  for (const DeckFleet& deck : fleet) fleet_records.push_back(deck.record);
  Json::Record record{{"vertiports", Json::List(vertiports.begin(), vertiports.end())},
                      {"pairs", std::move(pair_records)},
                      {"daily_trips", OrNull(daily_trips)},
                      {"weights", std::move(weight_records)},
                      {"demand_mode", TextOf(demand_mode)},
                      {"capacity_pct", OrNull(capacity_pct)},
                      {"od_timing", TextOf(od_timing)},
                      {"objective", TextOf(objective)},
                      {"start_minutes", start_minutes},
                      {"end_minutes", end_minutes},
                      {"seed", seed},
                      {"fleet", std::move(fleet_records)}};
  if (mixed_fleet) record.Append("fleet_policy", kMixedFleet);
  record.Append("scenario_date", scenario_date);
  record.Append("planning", planning.ToRecord());
  record.Append("manual_preference",
                manual ? Json(Json::Record{{"seats", OrNull(manual->seats)},
                                           {"vertiport", OrNull(manual->vertiport)}})
                       : Json());
  record.Append("review_only", review_only);
  record.Append("demand_release", TextOf(release));
  return record;
}

}  // namespace aerodt::solutions::aam::mission
