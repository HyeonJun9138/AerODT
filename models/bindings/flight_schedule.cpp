// A day crosses the border as plain dicts: a schedule is read once and then belongs to Python, where the session, the planner
// and the tests copy its rows, write into them and store them (`dict(row, x=1)`, `row['x'] = ...`, json.dumps). The questions
// about a day read from those dicts the members they need. A calculation in C++ takes the DaySchedule itself, and a FlightRow
// it holds is shown to Python as a live record: `FlightRow` below.

#include <algorithm>
#include <functional>
#include <string>
#include <tuple>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/models/flight_schedule_members.hpp"
#include "aerodt/models/vertiport_layout.hpp"
#include "day_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using aerodt::foundation::records::Json;
using models::DaySchedule;
using models::FleetRow;
using models::FlightRow;
using python::Field;
using python::FieldIf;
using python::Key;
using python::Truthy;

namespace {

// ---- the clock and the cabins

py::object ClockSeconds(const py::object& text) {
  if (!Truthy(text)) return py::none();
  // Anything else that is no text is refused in Python's own words.
  const std::string letters = PyUnicode_Check(text.ptr()) ? AnyText(text) : AnyText(text.attr("strip")());
  const auto seconds = models::ClockSeconds(letters);
  return seconds ? py::object(py::int_(*seconds)) : py::none();
}

std::string ClockText(const py::object& seconds) {
  if (seconds.is_none()) return {};
  if (PyFloat_CheckExact(seconds.ptr())) return models::ClockText(PyFloat_AS_DOUBLE(seconds.ptr()));
  static const py::object& kRound = *new py::object(py::module_::import("builtins").attr("round"));
  return models::ClockText(python::Real(kRound(seconds, 7)));
}

// The classes as Python shows them, each with the battery of its airframe out of `energy_profile(seats)`.
py::tuple SeatClasses(const py::object& energy_profile) {
  py::list classes;
  for (const models::SeatClass& item : models::SeatClasses()) {
    py::dict record;
    record["seats"] = item.seats;
    record["type_id"] = item.type_id;
    record["label"] = item.label;
    record["asset_id"] = item.asset_id;
    record["cruise_speed_mps"] = item.cruise_speed_mps;
    record["climb_speed_mps"] = item.climb_speed_mps;
    record["descent_speed_mps"] = item.descent_speed_mps;
    record["vertical_speed_mps"] = item.vertical_speed_mps;
    record["battery_capacity_kwh"] = energy_profile(item.seats)["capacity_kwh"];
    record["turnaround_seconds"] = item.turnaround_seconds;
    record["note"] = item.note;
    classes.append(record);
  }
  return py::tuple(classes);
}

py::tuple Names(std::span<const std::string_view> columns) {
  py::list names;
  for (const std::string_view column : columns) names.append(column);
  return py::tuple(names);
}

// ---- reading a file

// The vertiports as records with an id and a layout, or as objects with an id. One without an id is passed over.
models::DeckTable DecksFrom(const py::object& vertiports) {
  static const Key kId("id"), kLayout("layout");
  models::DeckTable decks;
  if (!Truthy(vertiports)) return decks;
  for (const auto record : vertiports) {
    const bool written = PyDict_Check(record.ptr());
    const py::object id = written ? FieldIf(record, kId) : py::getattr(record, "id", py::none());
    if (!Truthy(id)) continue;
    const py::object layout = written ? FieldIf(record, kLayout) : py::object();
    decks.Set(AnyText(py::str(id)), layout ? MarkingsFrom(layout) : models::DeckMarkings());
  }
  return decks;
}

Json ReadSchedule(const py::object& text, const py::object& vertiports, const py::object& name, const py::object& schedule_id,
                  const py::object& catalog) {
  const std::string letters = PyUnicode_Check(text.ptr()) ? AnyText(text) : std::string();
  const models::ScheduleSource source{.vertiports = DecksFrom(vertiports),
                                      .name = TextOrEmpty(name),
                                      .schedule_id = TextOrEmpty(schedule_id),
                                      .catalog = CatalogFrom(catalog)};
  try {
    const py::gil_scoped_release unlocked;  // a day of 20,000 flights takes a third of a second
    return models::ReadSchedule(letters, source)->ToRecord();
  } catch (const aerodt::foundation::records::CsvError& error) {
    PyErr_SetString(py::module_::import("csv").attr("Error").ptr(), error.what());
    throw py::error_already_set();
  }
}

// ---- what a day says. The members are read in the order the calculation asks for them, so that of several that are missing
// the same one is named.

std::int64_t WholeOf(py::handle row, const Key& name) { return Whole(Field(row, name)); }
double RealOf(py::handle row, const Key& name) { return python::Real(Field(row, name)); }
std::optional<double> TimeOf(py::handle row, const Key& name) {
  const py::object value = Field(row, name);
  return value.is_none() ? std::nullopt : std::optional(python::Real(value));
}

std::vector<py::object> RowsOf(const py::object& list) {
  std::vector<py::object> rows;
  for (const auto row : list) rows.push_back(py::reinterpret_borrow<py::object>(row));
  return rows;
}

Json Fleet(const py::object& flights) {
  static const Key kOffBlock("off_block_s"), kFlight("flight_id"), kAircraft("aircraft_id"), kSeats("seats"), kType("type_id"),
      kAsset("asset_id"), kOrigin("origin"), kStand("departure_stand");
  struct Source {
    py::object record;
    std::shared_ptr<FlightRow> row;
  };
  std::vector<Source> sources;
  for (auto& record : RowsOf(flights)) {
    auto row = std::make_shared<FlightRow>();
    row->off_block_s = RealOf(record, kOffBlock);
    row->flight_id = AnyText(Field(record, kFlight));
    sources.push_back({std::move(record), std::move(row)});
  }
  std::stable_sort(sources.begin(), sources.end(), [](const Source& a, const Source& b) {
    return std::tie(a.row->off_block_s, a.row->flight_id) < std::tie(b.row->off_block_s, b.row->flight_id);
  });
  std::unordered_set<std::string> known;
  std::vector<std::shared_ptr<FlightRow>> rows;
  for (const auto& [record, row] : sources) {
    row->aircraft_id = AnyText(Field(record, kAircraft));
    row->seats = WholeOf(record, kSeats);
    if (known.insert(row->aircraft_id).second) {  // its first flight says the rest
      row->type_id = AnyText(Field(record, kType));
      row->asset_id = TextOrEmpty(FieldIf(record, kAsset));
      row->origin = AnyText(Field(record, kOrigin));
      row->departure_stand = TextOrEmpty(Field(record, kStand));
    }
    rows.push_back(row);
  }
  Json::List fleet;
  for (const auto& aircraft : models::FleetOf(rows)) fleet.push_back(aircraft->ToRecord());
  return Json(std::move(fleet));
}

Json Window(const py::object& flights) {
  static const Key kOffBlock("off_block_s"), kTurnaround("turnaround_s"), kInBlock("in_block_s"), kTouchdown("touchdown_s");
  const std::vector<py::object> records = RowsOf(flights);
  std::vector<std::shared_ptr<FlightRow>> rows;
  for (const py::object& record : records) {
    rows.push_back(std::make_shared<FlightRow>());
    rows.back()->off_block_s = RealOf(record, kOffBlock);
  }
  for (std::size_t i = 0; i < records.size(); ++i) {
    rows[i]->turnaround_s = TimeOf(records[i], kTurnaround);
    rows[i]->in_block_s = TimeOf(records[i], kInBlock);
    rows[i]->touchdown_s = TimeOf(records[i], kTouchdown);
  }
  return models::WindowOf(rows).ToRecord();
}

py::dict Summary(const py::object& schedule, const py::object& catalog) {
  static const Key kFlights("flights"), kSeatClass("seat_class"), kOrigin("origin"), kPassengers("passengers"),
      kResolved("resolved"), kFlight("flight_id"), kPolicy("fleet_policy"), kId("schedule_id"), kDate("date"),
      kExclusions("planning_exclusions"), kFleet("aircraft"), kVertiports("vertiports"), kSeats("seats"),
      kAircraft("aircraft_id"), kAsset("asset_id"), kWindow("window"), kCount("problem_count"), kPath("route_path"),
      kError("route_error"), kProvisional("provisional_waypoints");
  static const auto& kSomePath =
      *new FlightRow::Names(std::make_shared<const std::vector<std::string>>(1));  // only that there is one is asked
  DaySchedule day;
  const py::object policy = FieldIf(schedule, kPolicy);
  day.fleet_policy = policy && PyUnicode_Check(policy.ptr()) ? AnyText(policy) : std::string();
  const bool mixed = day.fleet_policy == models::kMixedFleet;
  for (const auto record : Field(schedule, kFlights)) {
    auto row = std::make_shared<FlightRow>();
    row->seat_class = WholeOf(record, kSeatClass);
    row->origin = AnyText(Field(record, kOrigin));
    row->passengers = WholeOf(record, kPassengers);
    row->resolved = Truthy(Field(record, kResolved));
    if (!row->resolved) row->flight_id = AnyText(Field(record, kFlight));
    row->seats = WholeOf(record, kSeats);
    if (mixed) row->aircraft_id = AnyText(Field(record, kAircraft));
    if (FieldIf(record, kPath)) row->route_path = kSomePath;
    if (Truthy(FieldIf(record, kError))) row->route_error = "x";
    if (Truthy(FieldIf(record, kProvisional))) row->provisional_waypoints = kSomePath;
    day.flights.push_back(std::move(row));
  }
  const py::object id = Field(schedule, kId);
  const py::object date = Field(schedule, kDate);
  const py::object exclusions = FieldIf(schedule, kExclusions);
  if (Truthy(exclusions)) day.planning_exclusions.resize(py::len(exclusions));
  for (const auto record : Field(schedule, kFleet)) {
    auto aircraft = std::make_shared<FleetRow>();
    if (mixed) {
      aircraft->aircraft_id = AnyText(Field(record, kAircraft));
      aircraft->asset_id = AnyText(Field(record, kAsset));
    }
    day.aircraft.push_back(std::move(aircraft));
  }
  day.vertiports.resize(py::len(Field(schedule, kVertiports)));
  const py::object window = Field(schedule, kWindow);
  if (const py::object count = FieldIf(schedule, kCount)) day.problem_count = Whole(count);

  py::dict summary = python::FromJson(models::SummaryOf(day, CatalogFrom(catalog)));
  // What the summary passes on is the schedule's own.
  summary["schedule_id"] = id;
  summary["date"] = date;
  summary["window"] = window;
  if (summary.contains("planning_exclusions")) {
    py::list copies;
    for (const auto exclusion : exclusions) copies.append(NewDict(exclusion));
    summary["planning_exclusions"] = copies;
  }
  return summary;
}

Json InitialState(const py::object& schedule, const py::object& inventory) {
  static const Key kFleet("aircraft"), kHome("home"), kFirst("first_off_block_s"), kStand("stand"), kAircraft("aircraft_id"),
      kSeats("seats"), kSeatClass("seat_class"), kAsset("asset_id"), kType("type_id"), kFlights("flights"), kId("schedule_id"),
      kWindow("window"), kStart("start_s"), kOpens("start");
  DaySchedule day;
  models::StandInventory stands;
  const std::vector<py::object> records = RowsOf(Field(schedule, kFleet));
  for (const py::object& record : records) {
    auto aircraft = std::make_shared<FleetRow>();
    const py::object home = Field(record, kHome);
    aircraft->home = AnyText(home);
    aircraft->first_off_block_s = RealOf(record, kFirst);
    aircraft->stand = TextOrEmpty(Field(record, kStand));
    aircraft->aircraft_id = AnyText(Field(record, kAircraft));
    aircraft->seats = WholeOf(record, kSeats);
    aircraft->seat_class = WholeOf(record, kSeatClass);
    aircraft->asset_id = TextOrEmpty(Field(record, kAsset));
    aircraft->type_id = TextOrEmpty(Field(record, kType));
    aircraft->flights.resize(py::len(Field(record, kFlights)));
    if (!inventory.is_none() && !stands.Contains(aircraft->home)) {
      std::vector<std::string>& names = stands[aircraft->home];
      for (const auto stand : inventory.attr("get")(home, py::tuple())) names.push_back(AnyText(stand));
    }
    day.aircraft.push_back(std::move(aircraft));
  }
  models::InitialState state = models::InitialStateOf(day, inventory.is_none() ? nullptr : &stands);
  state.schedule_id = AnyText(Field(schedule, kId));
  const py::object window = Field(schedule, kWindow);
  state.opens_s = RealOf(window, kStart);
  state.opens = AnyText(Field(window, kOpens));
  return state.ToRecord();
}

// ---- a flight that C++ holds, seen as the dict it is in Python

// The members of flight_schedule_members.hpp as members of a RecordClass. A path and a way over the deck never change once they
// are there, so Python gets the same list and the same dict at every look, also from a copy of the row.
class Face {
 public:
  explicit Face(python::RecordClass<FlightRow>& type) : type_(type) {}

  template <typename Value>
  void Field(const char* name, Value FlightRow::* member) {
    if constexpr (std::is_same_v<Value, std::string>) {
      Always(name, [member](const FlightRow& row) -> py::object { return python::FromJson(Json(row.*member)); },
             [member](FlightRow& row, const py::object& value) { row.*member = TextOrEmpty(value); });
    } else if constexpr (std::is_same_v<Value, Json::Record>) {
      Always(name, [member](const FlightRow& row) { return python::FromJson(Json(row.*member)); },
             [member](FlightRow& row, const py::object& value) { row.*member = python::ToJson(value).AsRecord(); });
    } else {
      type_.Field(name, member);
    }
  }
  void Clock(const char* name, double FlightRow::* member) {
    Always(name, [member](const FlightRow& row) { return Seconds(row.*member); },
           [member](FlightRow& row, const py::object& value) { row.*member = python::Real(value); });
  }
  template <typename Value>
  void Nullable(const char* name, std::optional<Value> FlightRow::* member) {
    type_.Nullable(name, member);
  }
  void ClockOrNull(const char* name, std::optional<double> FlightRow::* member) {
    Always(name, [member](const FlightRow& row) { return row.*member ? Seconds(*(row.*member)) : py::none(); },
           [member](FlightRow& row, const py::object& value) {
             row.*member = value.is_none() ? std::nullopt : std::optional(python::Real(value));
           });
  }
  void ListOrNull(const char* name, FlightRow::Names FlightRow::* member) {
    Always(name, [member](const FlightRow& row) { return List(row.*member); }, SetList(member));
  }
  template <typename Value>
  void Optional(const char* name, std::optional<Value> FlightRow::* member) {
    type_.Optional(name, member);
  }
  void ListIfAny(const char* name, FlightRow::Names FlightRow::* member) {
    type_.Custom(name, [member](const FlightRow& row) { return row.*member != nullptr; },
                 [member](const FlightRow& row) { return List(row.*member); }, SetList(member),
                 [member](FlightRow& row) { (row.*member).reset(); });
  }
  void Flag(const char* name, bool FlightRow::* member) { type_.Flag(name, member); }
  void TaxiWay(const char* name, std::shared_ptr<const models::TaxiRoute> FlightRow::* member) {
    type_.Custom(
        name, [member](const FlightRow& row) { return row.*member != nullptr; },
        [member](const FlightRow& row) {
          const auto& way = row.*member;
          return python::SharedFace(way, [&] { return Way(*way); });
        },
        [member](FlightRow& row, const py::object& value) {
          row.*member = value.is_none() ? nullptr : models::schedule_members::TaxiWayFromRecord(python::ToJson(value));
        },
        [member](FlightRow& row) { (row.*member).reset(); });
  }
  void Others(Json::Record FlightRow::* member) { type_.Others(member); }

 private:
  using Get = std::function<py::object(const FlightRow&)>;
  using Set = std::function<void(FlightRow&, const py::object&)>;

  // A member that cannot be taken away: `del` puts back what a new row has.
  void Always(const char* name, Get get, Set set) {
    const auto erase = [get, set](FlightRow& row) { set(row, get(FlightRow())); };
    type_.Custom(name, [](const FlightRow&) { return true; }, std::move(get), std::move(set), erase);
  }
  static py::object Seconds(double value) { return python::FromJson(models::schedule_members::ClockValue(value)); }
  static py::object List(const FlightRow::Names& names) {
    return python::SharedFace(names, [&] {
      py::list list;
      for (const std::string& name : *names) list.append(python::FromJson(Json(name)));
      return list;
    });
  }
  // Its points are pairs, as the engine makes them; a record knows lists only.
  static py::object Way(const models::TaxiRoute& way) {
    py::dict record = python::FromJson(models::schedule_members::TaxiWayRecord(way));
    py::list points;
    for (const auto& point : way.points) points.append(py::make_tuple(point.latitude_deg, point.longitude_deg));
    record["points"] = points;
    return record;
  }
  static Set SetList(FlightRow::Names FlightRow::* member) {
    return [member](FlightRow& row, const py::object& value) {
      if (value.is_none()) {
        (row.*member).reset();
        return;
      }
      std::vector<std::string> names;
      for (const auto name : value) names.push_back(AnyText(name));
      row.*member = std::make_shared<const std::vector<std::string>>(std::move(names));
    };
  }

  python::RecordClass<FlightRow>& type_;
};

}  // namespace

AERODT_PYTHON_BINDING(flight_schedule, "aam_fleet") {
  TranslateRefusals();
  module.attr("SCHEMA_VERSION") = models::kScheduleSchemaVersion;
  module.attr("REQUIRED_COLUMNS") = Names(models::RequiredColumns());
  module.attr("OPTIONAL_COLUMNS") = Names(models::OptionalColumns());
  module.attr("TIME_COLUMNS") = Names(models::TimeColumns());
  module.attr("UNRESOLVED_STATUS") = models::kUnresolvedStatus;
  module.attr("READY_STATUS") = models::kReadyStatus;
  module.attr("MAX_FLIGHTS") = models::kMostFlights;
  module.attr("MAX_BYTES") = models::kLargestScheduleBytes;
  module.attr("DAY_SECONDS") = models::kDaySeconds;
  module.attr("ROLLOVER_SECONDS") = models::kRolloverSeconds;

  module.def("seat_classes", &SeatClasses, py::arg("energy_profile"));
  // The seats of the class that a cabin of this size flies in.
  module.def("seat_class", [](const py::object& seats) { return models::SeatClassFor(Whole(seats)).seats; }, py::arg("seats"));
  module.def("clock_seconds", &ClockSeconds, py::arg("text"),
             "`HH:MM:SS` or `HH:MM` as seconds from midnight, None when it is blank, ValueError when it is malformed.");
  module.def("clock_text", &ClockText, py::arg("seconds"), "Seconds from midnight back as `HH:MM:SS`, past midnight included.");

  module.def("read_schedule", &ReadSchedule, py::arg("text"), py::arg("vertiports"), py::arg("name"), py::arg("schedule_id"),
             py::arg("catalog"));
  module.def("fleet", &Fleet, py::arg("flights"), "Every aircraft in the day, with where it starts and what it flies.");
  module.def("window", &Window, py::arg("flights"), "When the day opens and closes, in seconds from the date's midnight.");
  module.def("summary", &Summary, py::arg("schedule"), py::arg("catalog"));
  module.def("initial_state", &InitialState, py::arg("schedule"), py::arg("inventory") = py::none(),
             "Where every aircraft stands when the day opens, one entry per aircraft and stand.");

  // The day as a calculation in C++ holds it, written out again. Only the tests of that border ask for it.
  module.def("day_record", [](const py::object& schedule) { return DaySchedule::FromRecord(python::ToJson(schedule)).ToRecord(); },
             py::arg("schedule"));

  python::RecordClass<FlightRow> flight(module, "FlightRow");
  models::schedule_members::OfFlight(Face(flight));
}
