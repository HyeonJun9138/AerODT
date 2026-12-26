#include "aerodt/engine/simulation/managed_traffic.hpp"

#include <algorithm>
#include <iterator>
#include <numeric>
#include <tuple>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/models/demand_profile.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::CeilToInteger;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

[[noreturn]] void Refuse(std::string reason) { throw foundation::text::Refusal(std::move(reason)); }

template <typename Values>
[[nodiscard]] auto ValueNamed(const Values& values, std::string_view name) -> std::optional<typename Values::value_type> {
  for (const auto value : values)
    if (NameOf(value) == name) return value;
  return std::nullopt;
}

template <typename Values>
[[nodiscard]] Json NamesOf(const Values& values) {
  Json::List names;
  for (const auto value : values) names.emplace_back(NameOf(value));
  return names;
}

// The measured fields of a profile and what each may be, in the order in which they are checked and written.
struct MeasuredField {
  const char* name;
  double TrafficProfile::*value;
  double low;
  double high;
};
constexpr std::array<MeasuredField, 13> kMeasuredFields{{
    {"cruise_mps", &TrafficProfile::cruise_mps, 5, 150},
    {"terminal_mps", &TrafficProfile::terminal_mps, 3, 150},
    {"takeoff_s", &TrafficProfile::takeoff_s, 0, 600},
    {"landing_s", &TrafficProfile::landing_s, 0, 600},
    {"departure_separation_s", &TrafficProfile::departure_separation_s, 5, 1800},
    {"arrival_separation_s", &TrafficProfile::arrival_separation_s, 5, 1800},
    {"link_separation_m", &TrafficProfile::link_separation_m, 50, 50000},
    {"crossing_separation_s", &TrafficProfile::crossing_separation_s, 0, 600},
    {"turnaround_s", &TrafficProfile::turnaround_s, 0, 14400},
    {"load_factor", &TrafficProfile::load_factor, 0, 1},
    {"on_time_s", &TrafficProfile::on_time_s, 0, 3600},
    {"late_s", &TrafficProfile::late_s, 30, 14400},
    {"endurance_s", &TrafficProfile::endurance_s, 300, 36000},
}};
constexpr double kMinimumMixedGapS = 5;
constexpr double kMaximumGapS = 1800;

}  // namespace

std::string_view NameOf(TrafficSituation situation) {
  static constexpr std::array<std::string_view, 7> kNames{"departure_fato", "arrival_entry", "in_trail", "crossing",
                                                          "arrival_fato",   "no_stand",      "late"};
  return kNames[static_cast<std::size_t>(situation)];
}
std::string_view NameOf(TrafficAction action) {
  static constexpr std::array<std::string_view, 10> kNames{"ground_wait", "air_hold",   "wait_on_fato", "slow_down",
                                                           "reroute",     "other_fato", "change_level", "divert",
                                                           "cancel",      "carry_on"};
  return kNames[static_cast<std::size_t>(action)];
}
std::string_view NameOf(TrafficOrderKey key) {
  static constexpr std::array<std::string_view, 3> kNames{"request", "passengers", "distance"};
  return kNames[static_cast<std::size_t>(key)];
}
std::string_view NameOf(TrafficPlaceKind kind) {
  static constexpr std::array<std::string_view, 4> kNames{"fato", "link", "node", "vertiport"};
  return kNames[static_cast<std::size_t>(kind)];
}
std::string_view NameOf(TrafficFlightStatus status) {
  static constexpr std::array<std::string_view, 4> kNames{"completed", "diverted", "cancelled", "unresolved"};
  return kNames[static_cast<std::size_t>(status)];
}
std::optional<TrafficSituation> TrafficSituationNamed(std::string_view name) { return ValueNamed(kTrafficSituations, name); }
std::optional<TrafficAction> TrafficActionNamed(std::string_view name) { return ValueNamed(kTrafficActions, name); }
std::optional<TrafficOrderKey> TrafficOrderKeyNamed(std::string_view name) { return ValueNamed(kTrafficOrderKeys, name); }

std::span<const TrafficAction> AllowedActions(TrafficSituation situation) {
  using enum TrafficAction;
  static constexpr std::array kDepartureFato{kGroundWait, kOtherFato, kCancel};
  static constexpr std::array kArrivalEntry{kGroundWait, kCancel};
  static constexpr std::array kOnTheWay{kGroundWait, kAirHold, kSlowDown, kReroute, kChangeLevel, kCancel};
  static constexpr std::array kArrivalFato{kAirHold, kGroundWait, kSlowDown, kOtherFato, kDivert, kCancel};
  static constexpr std::array kNoStand{kAirHold, kWaitOnFato, kGroundWait, kSlowDown, kDivert, kCancel};
  static constexpr std::array kLate{kCarryOn, kCancel};
  switch (situation) {
    case TrafficSituation::kDepartureFato: return kDepartureFato;
    case TrafficSituation::kArrivalEntry: return kArrivalEntry;
    case TrafficSituation::kInTrail:
    case TrafficSituation::kCrossing: return kOnTheWay;
    case TrafficSituation::kArrivalFato: return kArrivalFato;
    case TrafficSituation::kNoStand: return kNoStand;
    case TrafficSituation::kLate: break;
  }
  return kLate;
}

bool IsAllowed(TrafficSituation situation, TrafficAction action) {
  const auto actions = AllowedActions(situation);
  return std::find(actions.begin(), actions.end(), action) != actions.end();
}

TrafficProfile TrafficProfile::Validated(const Json& given) {
  const Json raw = given.Truthy() ? given : Json::Object();
  if (!raw.IsRecord()) Refuse("traffic: object expected");
  TrafficProfile profile;
  const auto whole = [&](const char* key, std::int64_t low, std::int64_t high, std::int64_t otherwise) {
    const Json* const value = raw.Find(key);
    if (!value) return otherwise;
    if (!value->IsInteger() || value->AsInteger() < low || value->AsInteger() > high)
      Refuse(std::string(key) + ": whole number from " + std::to_string(low) + " to " + std::to_string(high));
    return value->AsInteger();
  };
  const auto measured = [&](const char* key, double low, double high) -> std::optional<double> {
    const Json* const value = raw.Find(key);
    if (!value || value->IsNull()) return std::nullopt;
    return foundation::records::CheckedReal(*value, key, low, high);
  };
  profile.start_minutes = whole("start_minutes", 0, 1439, profile.start_minutes);
  profile.end_minutes = whole("end_minutes", 1, 1440, profile.end_minutes);
  if (profile.end_minutes - profile.start_minutes < 30)
    Refuse("end_minutes: the operating window must be at least 30 minutes");
  const Json* const weights = raw.Find("weights");
  if (weights && !weights->IsRecord()) Refuse("weights: object expected");
  profile.daily_flights = whole("daily_flights", 1, kMaxTrafficFlights, profile.daily_flights);
  if (weights)
    for (const auto& [port, weight] : weights->AsRecord().Members())
      profile.weights[port] = weight.IsNull() ? 1.0 : foundation::records::CheckedReal(weight, "weights." + port, 0, 1000);
  profile.seed = whole("seed", 0, 2147483647, profile.seed);
  profile.seats = static_cast<int>(whole("seats", 1, 30, profile.seats));
  profile.altitude_levels = static_cast<int>(whole("altitude_levels", 1, 4, profile.altitude_levels));
  for (const MeasuredField& field : kMeasuredFields)
    if (const auto value = measured(field.name, field.low, field.high)) profile.*field.value = *value;
  profile.mixed_separation_s = measured("mixed_separation_s", kMinimumMixedGapS, kMaximumGapS);
  profile.entry_separation_s = measured("entry_separation_s", 0, kMaximumGapS);
  if (profile.entry_separation_s) {
    const Json per_fato = raw.Get("entry_per_fato", true);
    if (!per_fato.IsBool()) Refuse("entry_per_fato: boolean expected");
    profile.entry_per_fato = per_fato.AsBool();
  }
  return profile;
}

Json TrafficProfile::ToRecord() const {
  Json::Record weight_records;
  for (const auto& [port, weight] : weights) weight_records.Append(port, weight);
  Json::Record record;
  record.Append("daily_flights", daily_flights);
  record.Append("start_minutes", start_minutes);
  record.Append("end_minutes", end_minutes);
  record.Append("weights", std::move(weight_records));
  record.Append("seed", seed);
  record.Append("seats", seats);
  record.Append("altitude_levels", altitude_levels);
  for (const MeasuredField& field : kMeasuredFields) record.Append(field.name, this->*field.value);
  if (mixed_separation_s) record.Append("mixed_separation_s", *mixed_separation_s);
  if (entry_separation_s) {
    record.Append("entry_separation_s", *entry_separation_s);
    record.Append("entry_per_fato", entry_per_fato);
  }
  return record;
}

std::vector<TrafficRequest> DayRequests(const TrafficProfile& traffic, const ReachableVertiports& reachable) {
  struct Pair {
    const std::string* origin;
    const std::string* destination;
    double weight;
  };
  const auto weight_of = [&](const std::string& port) {
    const double* const weight = traffic.weights.Find(port);
    return weight ? *weight : 1.0;
  };
  std::vector<Pair> pairs;
  for (const auto& [origin, destinations] : reachable)
    for (const std::string& destination : destinations)
      if (const double weight = weight_of(origin) * weight_of(destination); weight > 0)
        pairs.push_back({&origin, &destination, weight});

  // The flights of the day over its hours, as whole ones: who is owed the most by the rounding gets the next.
  struct Hour {
    double begin_s;
    double end_s;
    double share;
    double exact{};
    std::int64_t flights{};
  };
  const double start_s = static_cast<double>(traffic.start_minutes) * 60.0;
  const double end_s = static_cast<double>(traffic.end_minutes) * 60.0;
  std::vector<Hour> hours;
  for (std::int64_t hour = FloorToInteger(start_s / 3600.0); hour < CeilToInteger(end_s / 3600); ++hour) {
    const double begin = MaxOf(start_s, static_cast<double>(hour) * 3600.0);
    const double finish = MinOf(end_s, static_cast<double>(hour + 1) * 3600.0);
    const double share = models::kHourlyDeparturePct[static_cast<std::size_t>(hour % 24)] * (finish - begin) / 3600.0;
    if (finish > begin && share > 0) hours.push_back({begin, finish, share});
  }
  if (pairs.empty() || hours.empty()) return {};
  const double total_share = SumOf(hours, [](const Hour& hour) { return hour.share; });
  std::int64_t left = traffic.daily_flights;
  for (Hour& hour : hours) {
    hour.exact = static_cast<double>(traffic.daily_flights) * hour.share / total_share;
    hour.flights = FloorToInteger(hour.exact);
    left -= hour.flights;
  }
  std::vector<Hour*> owed;
  for (Hour& hour : hours) owed.push_back(&hour);
  std::stable_sort(owed.begin(), owed.end(), [](const Hour* a, const Hour* b) {
    return static_cast<double>(a->flights) - a->exact < static_cast<double>(b->flights) - b->exact;
  });
  for (std::int64_t i = 0; i < left && i < std::ssize(owed); ++i) ++owed[static_cast<std::size_t>(i)]->flights;

  const double total_weight = SumOf(pairs, [](const Pair& pair) { return pair.weight; });
  std::vector<double> edges;
  double running = 0.0;
  for (const Pair& pair : pairs) edges.push_back(running += pair.weight);

  struct Drawn {
    double at_s;
    const Pair* pair;
    std::int64_t aboard;
  };
  std::vector<Drawn> drawn;
  foundation::random::MersenneTwister random(static_cast<std::uint64_t>(traffic.seed));
  for (const Hour& hour : hours) {
    if (hour.flights == 0) continue;
    const auto count = static_cast<double>(hour.flights);
    const double first = random.Random();
    std::vector<std::int64_t> order(static_cast<std::size_t>(hour.flights));
    std::iota(order.begin(), order.end(), std::int64_t{0});
    random.Shuffle(order);
    for (std::size_t slot = 0; slot < order.size(); ++slot) {
      const double wanted = (first + static_cast<double>(slot)) / count * total_weight;
      const auto edge = static_cast<std::size_t>(std::upper_bound(edges.begin(), edges.end(), wanted) - edges.begin());
      const double at_s =
          hour.begin_s + (static_cast<double>(order[slot]) + random.Random()) / count * (hour.end_s - hour.begin_s);
      // Seats filled around the load factor, at least one aboard.
      std::int64_t aboard = 0;
      for (int seat = 0; seat < traffic.seats; ++seat)
        if (random.Random() < traffic.load_factor) ++aboard;
      drawn.push_back({at_s, &pairs[std::min(pairs.size() - 1, edge)], std::max<std::int64_t>(1, aboard)});
    }
  }
  std::sort(drawn.begin(), drawn.end(), [](const Drawn& a, const Drawn& b) {
    return std::tie(a.at_s, *a.pair->origin, *a.pair->destination, a.aboard) <
           std::tie(b.at_s, *b.pair->origin, *b.pair->destination, b.aboard);
  });
  std::vector<TrafficRequest> requests;
  requests.reserve(drawn.size());
  for (const Drawn& one : drawn) {
    std::string number = std::to_string(requests.size() + 1);
    number.insert(0, number.size() < 6 ? 6 - number.size() : 0, '0');
    requests.push_back({"FPL" + number, *one.pair->origin, *one.pair->destination, RoundToDigits(one.at_s, 1), one.aboard});
  }
  return requests;
}

Json TrafficOptions() {
  Json::Record allowed;
  for (const TrafficSituation situation : kTrafficSituations)
    allowed.Append(std::string(NameOf(situation)), NamesOf(AllowedActions(situation)));
  return Json::Object({{"schema_version", kTrafficSchemaVersion},
                       {"traffic", TrafficProfile().ToRecord()},
                       {"situations", NamesOf(kTrafficSituations)},
                       {"actions", NamesOf(kTrafficActions)},
                       {"allowed", std::move(allowed)},
                       {"priority_keys", NamesOf(kTrafficOrderKeys)},
                       {"limits", Json::Object({{"daily_flights", kMaxTrafficFlights}, {"events", kMaxTrafficEvents}})}});
}

}  // namespace aerodt::engine::simulation
