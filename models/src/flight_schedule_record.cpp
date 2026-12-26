// The records of a day as Json, there and back.

#include <algorithm>
#include <cmath>
#include <limits>
#include <string>
#include <type_traits>
#include <utility>

#include "aerodt/models/flight_schedule_members.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::records::Json;
using foundation::records::ListOf;
using schedule_members::ClockValue;
using schedule_members::WholeOf;

namespace {

using Texts = std::vector<std::string>;
template <typename Row>
using SharedRows = std::vector<std::shared_ptr<Row>>;

Texts TextsOf(const Json& list) {
  Texts texts;
  for (const Json& item : list.AsList()) texts.push_back(item.AsText());
  return texts;
}

template <typename Row>
Json RowsValue(const SharedRows<Row>& rows) {
  Json::List list;
  list.reserve(rows.size());
  for (const auto& row : rows) list.push_back(row->ToRecord());
  return Json(std::move(list));
}

template <typename Row>
SharedRows<Row> RowsOf(const Json& list) {
  SharedRows<Row> rows;
  for (const Json& record : list.AsList()) rows.push_back(std::make_shared<Row>(Row::FromRecord(record)));
  return rows;
}

// ---- the members of a row or of the day, one after the other (flight_schedule_members.hpp)

template <typename Row>
class Writer {
 public:
  Writer(const Row& row, Json::Record& record) : row_(row), record_(record) {}

  void Always(const char* name, std::int64_t value) { record_.Append(name, value); }
  template <typename Value>
  void Field(const char* name, Value Row::* member) {
    if constexpr (std::is_same_v<Value, Texts>) {
      record_.Append(name, ListOf(row_.*member));
    } else {
      record_.Append(name, Json(row_.*member));
    }
  }
  void Clock(const char* name, double Row::* member) { record_.Append(name, ClockValue(row_.*member)); }
  template <typename Value>
  void Nullable(const char* name, std::optional<Value> Row::* member) {
    record_.Append(name, row_.*member ? Json(*(row_.*member)) : Json());
  }
  void ClockOrNull(const char* name, std::optional<double> Row::* member) {
    record_.Append(name, row_.*member ? ClockValue(*(row_.*member)) : Json());
  }
  void ListOrNull(const char* name, FlightRow::Names Row::* member) {
    record_.Append(name, row_.*member ? ListOf(*(row_.*member)) : Json());
  }
  template <typename Value>
  void Optional(const char* name, std::optional<Value> Row::* member) {
    if (row_.*member) record_.Append(name, Json(*(row_.*member)));
  }
  void ListIfAny(const char* name, FlightRow::Names Row::* member) {
    if (row_.*member) record_.Append(name, ListOf(*(row_.*member)));
  }
  void ListIfAny(const char* name, Texts Row::* member) {
    if (!(row_.*member).empty()) record_.Append(name, ListOf(row_.*member));
  }
  void TextIfAny(const char* name, std::string Row::* member) {
    if (!(row_.*member).empty()) record_.Append(name, row_.*member);
  }
  void Flag(const char* name, bool Row::* member) {
    if (row_.*member) record_.Append(name, Json(true));
  }
  template <typename Item>
  void Rows(const char* name, SharedRows<Item> Row::* member) {
    record_.Append(name, RowsValue(row_.*member));
  }
  template <typename Item>
  void RowsIfAny(const char* name, std::vector<Item> Row::* member) {
    if ((row_.*member).empty()) return;
    Json::List list;
    for (const Item& item : row_.*member) list.push_back(item.ToRecord());
    record_.Append(name, std::move(list));
  }
  template <typename Item>
  void Part(const char* name, Item Row::* member) {
    record_.Append(name, (row_.*member).ToRecord());
  }
  void TaxiWay(const char* name, std::shared_ptr<const TaxiRoute> Row::* member) {
    if (row_.*member) record_.Append(name, schedule_members::TaxiWayRecord(*(row_.*member)));
  }
  void Others(Json::Record Row::* member) {
    for (const auto& [name, value] : (row_.*member).Members()) record_.Append(name, value);
  }

 private:
  const Row& row_;
  Json::Record& record_;
};

// A member that is not in the record, or null where a value belongs, keeps its default.
template <typename Row>
class Reader {
 public:
  Reader(const Json::Record& record, Row& row) : record_(record), row_(row), known_(record.Size(), false) {}

  void Always(const char* name, std::int64_t) { (void)Filled(name); }
  template <typename Value>
  void Field(const char* name, Value Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = ValueOf<Value>(*value);
  }
  void Clock(const char* name, double Row::* member) { Field(name, member); }
  template <typename Value>
  void Nullable(const char* name, std::optional<Value> Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = ValueOf<Value>(*value);
  }
  void ClockOrNull(const char* name, std::optional<double> Row::* member) { Nullable(name, member); }
  template <typename Value>
  void Optional(const char* name, std::optional<Value> Row::* member) {
    Nullable(name, member);
  }
  void ListOrNull(const char* name, FlightRow::Names Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = std::make_shared<const Texts>(TextsOf(*value));
  }
  void ListIfAny(const char* name, FlightRow::Names Row::* member) { ListOrNull(name, member); }
  void ListIfAny(const char* name, Texts Row::* member) { Field(name, member); }
  void TextIfAny(const char* name, std::string Row::* member) { Field(name, member); }
  void Flag(const char* name, bool Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = value->Truthy();
  }
  template <typename Item>
  void Rows(const char* name, SharedRows<Item> Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = RowsOf<Item>(*value);
  }
  template <typename Item>
  void RowsIfAny(const char* name, std::vector<Item> Row::* member) {
    if (const Json* const value = Filled(name))
      for (const Json& record : value->AsList()) (row_.*member).push_back(Item::FromRecord(record));
  }
  template <typename Item>
  void Part(const char* name, Item Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = Item::FromRecord(*value);
  }
  void TaxiWay(const char* name, std::shared_ptr<const TaxiRoute> Row::* member) {
    if (const Json* const value = Filled(name)) row_.*member = schedule_members::TaxiWayFromRecord(*value);
  }
  void Others(Json::Record Row::* member) {
    const auto& members = record_.Members();
    for (std::size_t i = 0; i < members.size(); ++i)
      if (!known_[i]) (row_.*member).Append(members[i].first, members[i].second);
  }

 private:
  template <typename Value>
  static Value ValueOf(const Json& value) {
    if constexpr (std::is_same_v<Value, std::string>) {
      return value.AsText();
    } else if constexpr (std::is_same_v<Value, bool>) {
      return value.Truthy();
    } else if constexpr (std::is_same_v<Value, std::int64_t>) {
      return value.IsReal() ? WholeOf(value.AsReal()) : value.AsInteger();
    } else if constexpr (std::is_same_v<Value, double>) {
      return value.AsReal();
    } else if constexpr (std::is_same_v<Value, Texts>) {
      return TextsOf(value);
    } else {
      return value.AsRecord();
    }
  }
  const Json* Filled(const char* name) {
    const Json* const value = record_.Find(name);
    if (!value) return nullptr;
    const auto& members = record_.Members();
    const auto place =
        std::find_if(members.begin(), members.end(), [value](const Json::Member& member) { return &member.second == value; });
    known_[static_cast<std::size_t>(place - members.begin())] = true;
    return value->IsNull() ? nullptr : value;
  }

  const Json::Record& record_;
  Row& row_;
  std::vector<bool> known_;  // by place: a name that belongs to a member
};

template <typename Row, typename Members>
Json Written(const Row& row, const Members& members) {
  Json::Record record;
  members(Writer<Row>(row, record));
  return Json(std::move(record));
}

template <typename Row, typename Members>
Row Read(const Json& record, const Members& members) {
  Row row;
  members(Reader<Row>(record.AsRecord(), row));
  return row;
}

const auto kFlightMembers = [](auto&& names) { schedule_members::OfFlight(names); };
const auto kAircraftMembers = [](auto&& names) { schedule_members::OfAircraft(names); };
const auto kExclusionMembers = [](auto&& names) { schedule_members::OfExclusion(names); };
const auto kDayMembers = [](auto&& names) { schedule_members::OfDay(names); };

}  // namespace

Json schedule_members::ClockValue(double seconds) {
  static constexpr double kExactly = 9007199254740992.0;  // 2^53
  if (std::trunc(seconds) == seconds && std::abs(seconds) < kExactly) return Json(static_cast<std::int64_t>(seconds));
  return Json(seconds);
}

std::int64_t schedule_members::WholeOf(double number) {
  static constexpr double kPastTheLast = 9223372036854775808.0;  // 2^63
  if (number >= kPastTheLast) return std::numeric_limits<std::int64_t>::max();
  if (!(number > -kPastTheLast)) return std::numeric_limits<std::int64_t>::min();  // also what is no number at all
  return static_cast<std::int64_t>(number);
}

Json schedule_members::TaxiWayRecord(const TaxiRoute& way) {
  Json::Record record;
  if (way.route_id) record.Append("route_id", *way.route_id);
  if (way.rank) record.Append("rank", *way.rank);
  record.Append("nodes", ListOf(way.nodes));
  Json::List points;
  for (const Geodetic& point : way.points) points.push_back(Json::Array({point.latitude_deg, point.longitude_deg}));
  record.Append("points", std::move(points));
  record.Append("distance_m", way.distance_m);
  if (way.clear_distance_m) record.Append("clear_distance_m", *way.clear_distance_m);
  if (way.blocked_by) record.Append("blocked_by", ListOf(*way.blocked_by));
  return Json(std::move(record));
}

std::shared_ptr<const TaxiRoute> schedule_members::TaxiWayFromRecord(const Json& record) {
  if (!record.Truthy()) return nullptr;
  auto way = std::make_shared<TaxiRoute>();
  way->route_id = record.TextIf("route_id");
  if (const auto rank = record.IntegerIf("rank")) way->rank = static_cast<int>(*rank);
  if (const Json* const nodes = record.Find("nodes")) way->nodes = TextsOf(*nodes);
  if (const Json* const points = record.Find("points")) {
    for (const Json& point : points->AsList()) {
      way->points.push_back({.latitude_deg = point.At(std::size_t{0}).AsReal(),
                             .longitude_deg = point.At(std::size_t{1}).AsReal(),
                             .altitude_m = 0.0});
    }
  }
  way->distance_m = record.RealOr("distance_m", 0.0);
  way->clear_distance_m = record.RealIf("clear_distance_m");
  if (const Json* const blockers = record.Find("blocked_by"); blockers && !blockers->IsNull())
    way->blocked_by = TextsOf(*blockers);
  return way;
}

Json FlightRow::ToRecord() const { return Written(*this, kFlightMembers); }
FlightRow FlightRow::FromRecord(const Json& record) { return Read<FlightRow>(record, kFlightMembers); }

Json FleetRow::ToRecord() const { return Written(*this, kAircraftMembers); }
FleetRow FleetRow::FromRecord(const Json& record) { return Read<FleetRow>(record, kAircraftMembers); }

Json PlanningExclusion::ToRecord() const { return Written(*this, kExclusionMembers); }
PlanningExclusion PlanningExclusion::FromRecord(const Json& record) {
  return Read<PlanningExclusion>(record, kExclusionMembers);
}

Json DayWindow::ToRecord() const {
  // The length of a day that opens and closes at once is written 0.0, every other one with the kind of number it has.
  return Json::Object({{"start_s", ClockValue(start_s)},
                       {"end_s", ClockValue(end_s)},
                       {"seconds", seconds == 0.0 ? Json(0.0) : ClockValue(seconds)},
                       {"start", start},
                       {"end", end}});
}

DayWindow DayWindow::FromRecord(const Json& record) {
  return {.start_s = record.RealOr("start_s", 0.0),
          .end_s = record.RealOr("end_s", 0.0),
          .seconds = record.RealOr("seconds", 0.0),
          .start = record.TextOr("start", ""),
          .end = record.TextOr("end", "")};
}

Json DaySchedule::ToRecord() const { return Written(*this, kDayMembers); }
DaySchedule DaySchedule::FromRecord(const Json& record) { return Read<DaySchedule>(record, kDayMembers); }

Json InitialState::ToRecord() const {
  Json::List rows;
  for (const Placement& placement : placements) {
    rows.push_back(Json::Object({{"aircraft_id", placement.aircraft_id},
                                 {"vertiport_id", placement.vertiport_id},
                                 {"stand_id", placement.stand_id},
                                 {"seats", placement.seats},
                                 {"seat_class", placement.seat_class},
                                 {"asset_id", placement.asset_id},
                                 {"type_id", placement.type_id},
                                 {"first_flight_s", ClockValue(placement.first_flight_s)},
                                 {"flights", placement.flights}}));
  }
  return Json::Object({{"schema_version", kScheduleSchemaVersion},
                       {"schedule_id", schedule_id},
                       {"opens_s", ClockValue(opens_s)},
                       {"opens", opens},
                       {"placements", std::move(rows)},
                       {"reassigned", ListOf(reassigned)}});
}

}  // namespace aerodt::models
