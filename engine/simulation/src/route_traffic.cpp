// What a day of study traffic may be, and the requests it makes. route_traffic_day.cpp plans the day,
// route_traffic_report.cpp adds it up.
#include "aerodt/engine/simulation/route_traffic.hpp"

#include <algorithm>
#include <iterator>
#include <numeric>
#include <span>
#include <tuple>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::CeilToInteger;
using foundation::numeric::FloorDivide;
using foundation::numeric::FloorModulo;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::SumOf;
using foundation::records::CheckedReal;
using foundation::records::Json;
using foundation::records::Number;

namespace {

constexpr std::int64_t kMaxDailyPassengers = 600000;
constexpr std::int64_t kMaxSeats = 30;
constexpr std::int64_t kMaxAircraftOfType = 256;
constexpr std::size_t kMaxAircraftTypes = 32;
constexpr std::size_t kLongestTypeId = 40;
constexpr std::size_t kLongestTypeName = 80;
constexpr std::int64_t kMaxLayers = 4;
constexpr std::int64_t kNarrowestLayersM = 30;
constexpr std::int64_t kWidestLayersM = 1000;

[[noreturn]] void Refuse(std::string reason) { throw foundation::text::Refusal(std::move(reason)); }

// The measured fields of a profile and what each may be, in the order in which they are checked and written.
struct MeasuredField {
  const char* name;
  double StudyTraffic::*value;
  double low;
  double high;
};
constexpr std::array<MeasuredField, 11> kMeasuredFields{{
    {"cruise_mps", &StudyTraffic::cruise_mps, 5, 150},
    {"terminal_mps", &StudyTraffic::terminal_mps, 3, 150},
    {"takeoff_s", &StudyTraffic::takeoff_s, 0, 600},
    {"landing_s", &StudyTraffic::landing_s, 0, 600},
    {"departure_separation_s", &StudyTraffic::departure_separation_s, 5, 1800},
    {"arrival_separation_s", &StudyTraffic::arrival_separation_s, 5, 1800},
    {"link_separation_m", &StudyTraffic::link_separation_m, 50, 50000},
    {"turnaround_s", &StudyTraffic::turnaround_s, 0, 14400},
    {"max_hold_s", &StudyTraffic::max_hold_s, 0, 14400},
    {"load_factor", &StudyTraffic::load_factor, 0, 1},
    {"on_time_s", &StudyTraffic::on_time_s, 0, 3600},
}};

[[nodiscard]] std::int64_t WholeIn(const Json* value, const std::string& field, std::int64_t low, std::int64_t high) {
  if (!value || !value->IsInteger() || value->AsInteger() < low || value->AsInteger() > high)
    Refuse(field + ": integer from " + std::to_string(low) + " to " + std::to_string(high));
  return value->AsInteger();
}

// A number, or nothing when it was left out or left empty.
[[nodiscard]] std::optional<double> RealIn(const Json* value, const std::string& field, double low, double high) {
  if (!value || value->IsNull()) return std::nullopt;
  return CheckedReal(*value, field, low, high);
}

[[nodiscard]] bool IsNameOfLength(const Json* value, std::size_t longest) {
  if (!value || !value->IsText()) return false;
  const std::size_t length = foundation::text::CharacterCount(foundation::text::Stripped(value->AsText()));
  return 1 <= length && length <= longest;
}

[[nodiscard]] std::vector<StudyAircraftType> FleetIn(const Json& kinds, double cruise_mps) {
  if (!kinds.IsList() || kinds.Size() > kMaxAircraftTypes) Refuse("fleet: at most 32 types expected");
  std::vector<StudyAircraftType> fleet;
  std::unordered_set<std::string> ids;
  for (const Json& kind : kinds.AsList()) {
    if (!kind.IsRecord()) Refuse("fleet: aircraft type expected");
    const Json* const id = kind.Find("id");
    const Json* const name = kind.Contains("name") ? kind.Find("name") : id;
    if (!IsNameOfLength(id, kLongestTypeId) || ids.contains(id->AsText())) Refuse("fleet.id: unique aircraft type required");
    if (!IsNameOfLength(name, kLongestTypeName)) Refuse("fleet.name: aircraft type name required");
    ids.insert(id->AsText());
    StudyAircraftType type;
    type.id = id->AsText();
    type.name = name->AsText();
    type.count = WholeIn(kind.Find("count"), "fleet.count", 1, kMaxAircraftOfType);
    if (const Json* const initial = kind.Find("initial")) {
      if (!initial->IsRecord()) Refuse("fleet.initial: vertiport counts expected");
      std::int64_t placed = 0;
      for (const auto& [vertiport, count] : initial->AsRecord().Members())
        placed += type.initial[vertiport] = WholeIn(&count, "fleet.initial", 0, type.count);
      if (placed > type.count) Refuse("fleet.initial: assigned more aircraft than the type count");
    }
    type.seats = static_cast<int>(WholeIn(kind.Find("seats"), "fleet.seats", 1, kMaxSeats));
    type.cruise_mps = RealIn(kind.Find("cruise_mps"), "fleet.cruise_mps", 5, 150).value_or(cruise_mps);
    fleet.push_back(std::move(type));
  }
  return fleet;
}

[[nodiscard]] std::vector<ScheduleRow> ScheduleIn(const Json& rows, const StudyTraffic& traffic) {
  if (!rows.IsList() || std::ssize(rows.AsList()) > kMaxStudyFlights)
    Refuse("schedule: list of up to 20000 OD rows expected");
  const auto named = [](const Json* port) { return port && port->IsText() && !port->AsText().empty(); };
  std::vector<ScheduleRow> schedule;
  for (const Json& given : rows.AsList()) {
    if (!given.IsRecord() || !named(given.Find("origin")) || !named(given.Find("destination")))
      Refuse("schedule: origin and destination required");
    ScheduleRow row{given.At("origin").AsText(), given.At("destination").AsText(), 0.0, {}, {}};
    if (row.origin == row.destination) Refuse("schedule: origin and destination must differ");
    const auto minute = RealIn(given.Find("departure_minutes"), "schedule.departure_minutes", 0, 1440);
    if (!minute || (traffic.demand_mode == DemandMode::kSchedule && !(static_cast<double>(traffic.start_minutes) <= *minute &&
                                                                      *minute < static_cast<double>(traffic.end_minutes))))
      Refuse("schedule.departure_minutes: must be inside the operating window");
    row.departure_minutes = *minute;
    if (const Json* const count = given.Find("count"); count && !count->IsNull())
      row.count = WholeIn(count, "schedule.count", 1, kMaxStudyFlights);
    if (const Json* const passengers = given.Find("passengers"); passengers && !passengers->IsNull())
      row.passengers = WholeIn(passengers, "schedule.passengers", 0, kMaxDailyPassengers);
    if (!row.count && !row.passengers) Refuse("schedule: count or passengers required");
    schedule.push_back(std::move(row));
  }
  return schedule;
}

[[nodiscard]] std::string RequestName(std::size_t number) {
  std::string digits = std::to_string(number);
  digits.insert(0, digits.size() < 6 ? 6 - digits.size() : 0, '0');
  return "FPL" + digits;
}

// One of `count` equal parts of the passengers; the first ones take what is left over.
[[nodiscard]] std::int64_t PartOf(std::int64_t passengers, std::int64_t count, std::int64_t index) {
  return FloorDivide(passengers, count) + (index < FloorModulo(passengers, count) ? 1 : 0);
}

[[nodiscard]] std::int64_t SeatsFilled(std::int64_t flights, const StudyTraffic& traffic) {
  return RoundToInteger(static_cast<double>(flights * traffic.seats) * traffic.load_factor);
}

[[nodiscard]] std::vector<StudyRequest> ScheduledRequests(const StudyTraffic& traffic, const std::vector<std::string>& ports) {
  const std::int64_t capacity = traffic.LargestCabin();
  const std::unordered_set<std::string> known(ports.begin(), ports.end());
  std::vector<StudyRequest> requests;
  for (const ScheduleRow& row : traffic.schedule) {
    if (!known.contains(row.origin) || !known.contains(row.destination)) Refuse("schedule: unknown origin or destination");
    const std::int64_t count = row.Flights(capacity);
    const std::int64_t passengers = row.passengers ? *row.passengers : SeatsFilled(count, traffic);
    if (std::ssize(requests) + count > kMaxStudyFlights) Refuse("schedule: more than 20000 requested flights");
    for (std::int64_t i = 0; i < count; ++i)
      requests.push_back({{}, row.origin, row.destination, row.departure_minutes * 60, PartOf(passengers, count, i)});
  }
  std::stable_sort(requests.begin(), requests.end(),
                   [](const StudyRequest& a, const StudyRequest& b) { return a.requested_s < b.requested_s; });
  for (std::size_t i = 0; i < requests.size(); ++i) requests[i].id = RequestName(i + 1);
  return requests;
}

}  // namespace

std::string_view NameOf(ArrivalManagement management) {
  return management == ArrivalManagement::kHold ? "hold" : "ground_delay";
}
std::string_view LabelOf(ArrivalManagement management) {
  return management == ArrivalManagement::kHold ? "공중 대기" : "출발 전 대기";
}
std::string_view NameOf(DemandMode mode) {
  static constexpr std::array<std::string_view, 3> kNames{"flights", "passengers", "schedule"};
  return kNames[static_cast<std::size_t>(mode)];
}

std::int64_t ScheduleRow::Flights(std::int64_t seats) const {
  return count ? *count : CeilToInteger(static_cast<double>(passengers.value_or(0)) / static_cast<double>(seats));
}

StudyTraffic::StudyTraffic() {
  std::copy(models::kHourlyDeparturePct.begin(), models::kHourlyDeparturePct.end(), hourly_weights.begin());
}

std::int64_t StudyTraffic::LargestCabin() const {
  if (!fleet || fleet->empty()) return seats;
  return std::max_element(fleet->begin(), fleet->end(), [](const auto& a, const auto& b) { return a.seats < b.seats; })->seats;
}

StudyTraffic StudyTraffic::Validated(const Json& given, const std::vector<FleetPort>* ports) {
  const Json raw = given.IsNull() ? Json::Object() : given;
  if (!raw.IsRecord()) Refuse("traffic: object expected");
  StudyTraffic traffic;
  const auto whole = [&](const char* key, std::int64_t low, std::int64_t high, std::int64_t otherwise) {
    const Json* const value = raw.Find(key);
    if (!value) return otherwise;
    if (!value->IsInteger() || value->AsInteger() < low || value->AsInteger() > high)
      Refuse(std::string(key) + ": whole number from " + std::to_string(low) + " to " + std::to_string(high));
    return value->AsInteger();
  };
  const auto integer = [&](const char* key, std::int64_t low, std::int64_t high, std::int64_t otherwise) {
    return raw.Contains(key) ? WholeIn(raw.Find(key), key, low, high) : otherwise;
  };
  traffic.start_minutes = whole("start_minutes", 0, 1439, traffic.start_minutes);
  traffic.end_minutes = whole("end_minutes", 1, 1440, traffic.end_minutes);
  if (traffic.end_minutes - traffic.start_minutes < 30)
    Refuse("end_minutes: the operating window must be at least 30 minutes");
  if (const Json* const weights = raw.Find("weights")) {
    if (!weights->IsRecord()) Refuse("weights: object expected");
    for (const auto& [port, weight] : weights->AsRecord().Members())
      traffic.weights[port] = RealIn(&weight, "weights." + port, 0, 1000).value_or(1.0);
  }
  if (const Json* const management = raw.Find("arrival_management")) {
    const auto found = std::find_if(kArrivalManagements.begin(), kArrivalManagements.end(), [&](ArrivalManagement one) {
      return management->IsText() && management->AsText() == NameOf(one);
    });
    if (found == kArrivalManagements.end()) Refuse("arrival_management: one of hold, ground_delay");
    traffic.arrival_management = *found;
  }
  traffic.daily_flights = whole("daily_flights", 1, kMaxStudyFlights, traffic.daily_flights);
  traffic.seed = whole("seed", 0, 2147483647, traffic.seed);
  traffic.seats = static_cast<int>(whole("seats", 1, kMaxSeats, traffic.seats));
  for (const MeasuredField& field : kMeasuredFields)
    if (const auto value = RealIn(raw.Find(field.name), field.name, field.low, field.high)) traffic.*field.value = *value;

  if (const Json* const mode = raw.Find("demand_mode")) {
    const auto modes = {DemandMode::kFlights, DemandMode::kPassengers, DemandMode::kSchedule};
    const auto found = std::find_if(modes.begin(), modes.end(),
                                    [&](DemandMode one) { return mode->IsText() && mode->AsText() == NameOf(one); });
    if (found == modes.end()) Refuse("demand_mode: flights, passengers or schedule expected");
    traffic.demand_mode = *found;
  }
  const Json* const hourly = raw.Find("hourly_weights");
  if (hourly && (!hourly->IsList() || hourly->Size() != traffic.hourly_weights.size()))
    Refuse("hourly_weights: 24 hourly weights expected");
  traffic.daily_passengers = integer("daily_passengers", 0, kMaxDailyPassengers, traffic.daily_passengers);
  if (hourly)
    for (std::size_t i = 0; i < traffic.hourly_weights.size(); ++i) {
      const auto weight = RealIn(&hourly->At(i), "hourly_weights", 0, 100000);
      traffic.hourly_weights[i] = weight ? Number(*weight) : Number(0);
    }
  traffic.altitude_layers = static_cast<int>(integer("altitude_layers", 1, kMaxLayers, traffic.altitude_layers));
  if (const auto spacing = RealIn(raw.Find("layer_spacing_m"), "layer_spacing_m", kNarrowestLayersM, kWidestLayersM))
    traffic.layer_spacing_m = *spacing;
  traffic.taxi_speed_mps = RealIn(raw.Find("taxi_speed_mps"), "taxi_speed_mps", 0.2, 15).value_or(traffic.taxi_speed_mps);
  if (const Json* const kinds = raw.Find("fleet"); kinds && !kinds->IsNull())
    traffic.fleet = FleetIn(*kinds, traffic.cruise_mps);
  if (const Json* const rows = raw.Find("schedule")) traffic.schedule = ScheduleIn(*rows, traffic);

  const bool scheduled = traffic.demand_mode == DemandMode::kSchedule;
  if (ports) {
    if (traffic.fleet) (void)StudyFleet(*ports, traffic.fleet, traffic.seats, traffic.cruise_mps);  // refuses what has no room
    const auto known = [&](const std::string& id) {
      return std::any_of(ports->begin(), ports->end(), [&](const FleetPort& port) { return port.id == id; });
    };
    if (scheduled && !std::all_of(traffic.schedule.begin(), traffic.schedule.end(), [&](const ScheduleRow& row) {
          return known(row.origin) && known(row.destination);
        }))
      Refuse("schedule: unknown origin or destination");
  }
  if (scheduled) {
    std::int64_t flights = 0;
    for (const ScheduleRow& row : traffic.schedule) flights += row.Flights(traffic.LargestCabin());
    if (flights > kMaxStudyFlights) Refuse("schedule: more than 20000 requested flights");
  }
  return traffic;
}

StudyTraffic StudyTraffic::FromRecord(const Json& record) {
  StudyTraffic traffic;
  const auto whole = [&](const char* key) { return record.At(key).AsInteger(); };
  traffic.daily_flights = whole("daily_flights");
  traffic.start_minutes = whole("start_minutes");
  traffic.end_minutes = whole("end_minutes");
  for (const auto& [port, weight] : record.At("weights").AsRecord().Members()) traffic.weights[port] = weight.AsReal();
  traffic.seed = whole("seed");
  if (record.At("arrival_management").AsText() == NameOf(ArrivalManagement::kGroundDelay))
    traffic.arrival_management = ArrivalManagement::kGroundDelay;
  traffic.seats = static_cast<int>(whole("seats"));
  for (const MeasuredField& field : kMeasuredFields) traffic.*field.value = record.At(field.name).AsReal();
  const std::string& mode = record.At("demand_mode").AsText();
  if (mode == NameOf(DemandMode::kPassengers)) traffic.demand_mode = DemandMode::kPassengers;
  if (mode == NameOf(DemandMode::kSchedule)) traffic.demand_mode = DemandMode::kSchedule;
  traffic.daily_passengers = whole("daily_passengers");
  for (std::size_t i = 0; i < traffic.hourly_weights.size(); ++i)
    traffic.hourly_weights[i] = record.At("hourly_weights").At(i).AsNumber();
  traffic.altitude_layers = static_cast<int>(whole("altitude_layers"));
  traffic.layer_spacing_m = record.At("layer_spacing_m").AsNumber();
  traffic.taxi_speed_mps = record.At("taxi_speed_mps").AsReal();
  if (const Json& kinds = record.At("fleet"); !kinds.IsNull()) {
    traffic.fleet.emplace();
    for (const Json& kind : kinds.AsList()) traffic.fleet->push_back(StudyAircraftType::FromRecord(kind));
  }
  for (const Json& row : record.At("schedule").AsList())
    traffic.schedule.push_back({row.At("origin").AsText(), row.At("destination").AsText(), row.At("departure_minutes").AsReal(),
                                row.IntegerIf("count"), row.IntegerIf("passengers")});
  return traffic;
}

Json StudyTraffic::ToRecord() const {
  Json::Record weight_records;
  for (const auto& [port, weight] : weights) weight_records.Append(port, weight);
  Json::List rows;
  for (const ScheduleRow& row : schedule) {
    Json::Record record{{"origin", row.origin}, {"destination", row.destination}, {"departure_minutes", row.departure_minutes}};
    if (row.count) record.Append("count", *row.count);
    if (row.passengers) record.Append("passengers", *row.passengers);
    rows.emplace_back(std::move(record));
  }
  Json kinds;
  if (fleet) {
    kinds = Json::Array();
    for (const StudyAircraftType& type : *fleet) kinds.Append(type.ToRecord());
  }
  Json::Record record;
  record.Append("daily_flights", daily_flights);
  record.Append("start_minutes", start_minutes);
  record.Append("end_minutes", end_minutes);
  record.Append("weights", std::move(weight_records));
  record.Append("seed", seed);
  record.Append("arrival_management", NameOf(arrival_management));
  record.Append("seats", seats);
  for (const MeasuredField& field : kMeasuredFields) record.Append(field.name, this->*field.value);
  record.Append("demand_mode", NameOf(demand_mode));
  record.Append("daily_passengers", daily_passengers);
  record.Append("hourly_weights", Json::List(hourly_weights.begin(), hourly_weights.end()));
  record.Append("altitude_layers", altitude_layers);
  record.Append("layer_spacing_m", layer_spacing_m);
  record.Append("taxi_speed_mps", taxi_speed_mps);
  record.Append("fleet", std::move(kinds));
  record.Append("schedule", std::move(rows));
  return record;
}

std::vector<StudyRequest> StudyRequests(const StudyTraffic& traffic, const ReachableVertiports& reachable,
                                        const std::vector<std::string>& ports) {
  if (traffic.demand_mode == DemandMode::kSchedule) return ScheduledRequests(traffic, ports);
  const std::int64_t capacity = traffic.LargestCabin();
  const bool of_passengers = traffic.demand_mode == DemandMode::kPassengers;
  const std::int64_t passengers = of_passengers ? traffic.daily_passengers : SeatsFilled(traffic.daily_flights, traffic);
  const std::int64_t flights =
      of_passengers ? CeilToInteger(static_cast<double>(passengers) / static_cast<double>(capacity)) : traffic.daily_flights;
  if (flights > kMaxStudyFlights) Refuse("daily_passengers: more than 20000 flights required at the chosen seat capacity");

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

  struct Hour {
    double begin_s;
    double end_s;
    double share;
    double exact{};
    std::int64_t flights{};
  };
  const double start_s = traffic.OpeningS(), end_s = traffic.ClosingS();
  std::vector<Hour> hours;
  for (std::int64_t hour = FloorToInteger(start_s / 3600); hour < CeilToInteger(end_s / 3600); ++hour) {
    const double begin = MaxOf(start_s, static_cast<double>(hour) * 3600.0);
    const double finish = MinOf(end_s, static_cast<double>(hour + 1) * 3600.0);
    const double share = traffic.hourly_weights[static_cast<std::size_t>(hour % 24)].Real() * (finish - begin) / 3600.0;
    if (finish > begin && share > 0) hours.push_back({begin, finish, share});
  }
  if (flights != 0 && pairs.empty()) Refuse("weights: at least one reachable OD pair needs demand weight");
  if (flights != 0 && hours.empty()) Refuse("hourly_weights: at least one operating hour needs demand weight");
  if (flights == 0) return {};

  // Hours first, by largest remainder, so the day adds up to the daily figure and follows the profile even when there are far
  // more pairs than flights.
  const double total_share = SumOf(hours, [](const Hour& hour) { return hour.share; });
  std::int64_t left = flights;
  for (Hour& hour : hours) {
    hour.exact = static_cast<double>(flights) * hour.share / total_share;
    hour.flights = FloorToInteger(hour.exact);
    left -= hour.flights;
  }
  std::vector<Hour*> owed;
  for (Hour& hour : hours) owed.push_back(&hour);
  std::stable_sort(owed.begin(), owed.end(), [](const Hour* a, const Hour* b) {
    return static_cast<double>(a->flights) - a->exact < static_cast<double>(b->flights) - b->exact;
  });
  for (std::int64_t i = 0; i < left && i < std::ssize(owed); ++i) ++owed[static_cast<std::size_t>(i)]->flights;

  // Within an hour the pairs are drawn evenly along their cumulative weights from a random start: every pair gets its share
  // over the day without clumping.
  const double total_weight = SumOf(pairs, [](const Pair& pair) { return pair.weight; });
  std::vector<double> edges;
  double running = 0.0;
  for (const Pair& pair : pairs) edges.push_back(running += pair.weight);
  struct Drawn {
    double at_s;
    const Pair* pair;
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
      drawn.push_back({at_s, &pairs[std::min(pairs.size() - 1, edge)]});
    }
  }
  std::sort(drawn.begin(), drawn.end(), [](const Drawn& a, const Drawn& b) {
    return std::tie(a.at_s, *a.pair->origin, *a.pair->destination) < std::tie(b.at_s, *b.pair->origin, *b.pair->destination);
  });
  std::vector<StudyRequest> requests;
  requests.reserve(drawn.size());
  for (const Drawn& one : drawn) {
    const std::size_t index = requests.size();
    requests.push_back({RequestName(index + 1), *one.pair->origin, *one.pair->destination,
                        MinOf(RoundToDigits(one.at_s, 1), end_s - 0.1),
                        PartOf(passengers, flights, static_cast<std::int64_t>(index))});
  }
  return requests;
}

Json StudyTrafficOptions() {
  Json::List managements;
  for (const ArrivalManagement management : kArrivalManagements)
    managements.push_back(Json::Object({{"id", NameOf(management)}, {"label", LabelOf(management)}}));
  return Json::Object(
      {{"schema_version", kStudyTrafficSchemaVersion},
       {"traffic", StudyTraffic().ToRecord()},
       {"arrival_management", std::move(managements)},
       {"hourly_departure_pct", Json::List(models::kHourlyDeparturePct.begin(), models::kHourlyDeparturePct.end())},
       {"limits", Json::Object({{"daily_flights", kMaxStudyFlights},
                                {"daily_passengers", kMaxDailyPassengers},
                                {"fleet_types", kMaxAircraftTypes},
                                {"type_count", kMaxAircraftOfType},
                                {"schedule_rows", kMaxStudyFlights},
                                {"altitude_layers", Json::Array({1, kMaxLayers})},
                                {"layer_spacing_m", Json::Array({kNarrowestLayersM, kWidestLayersM})}})}});
}

}  // namespace aerodt::engine::simulation
