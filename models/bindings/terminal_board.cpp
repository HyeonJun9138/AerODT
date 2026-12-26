#include "aerodt/models/terminal_board.hpp"

#include <initializer_list>
#include <optional>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace models = aerodt::models;

namespace {

using aerodt::communication::python::Field;
using aerodt::communication::python::FieldIf;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::communication::python::Text;
using aerodt::communication::python::Truthy;

// What the schedule calls the things of one end of a flight.
struct EndNames {
  Key vertiport_id, name, stand, fato, block_s, runway_s;
};

struct RecordNames {
  Key get{"get"}, flight_id{"flight_id"}, aircraft_id{"aircraft_id"}, passengers{"passengers"}, seats{"seats"};
  EndNames departure{Key("origin"),         Key("origin_name"), Key("departure_stand"),
                     Key("departure_fato"), Key("off_block_s"), Key("lift_off_s")};
  EndNames arrival{Key("destination"),  Key("destination_name"), Key("arrival_stand"),
                   Key("arrival_fato"), Key("in_block_s"),       Key("touchdown_s")};
  Key phase{"phase"}, airborne{"airborne"}, holding{"holding"};
  Key skid_carrier{"skid_carrier"}, carrier_pending{"carrier_pending"};
  Key off_block{"off_block"}, takeoff{"takeoff"}, touchdown{"touchdown"}, in_block{"in_block"}, cancelled{"cancelled"};
};

[[nodiscard]] const RecordNames& Names() {
  static const RecordNames names;
  return names;
}

[[nodiscard]] bool Is(const py::object& value, py::handle text) { return value && value.equal(text); }

[[nodiscard]] std::int64_t CountOf(const py::object& value) {
  return Truthy(value) ? py::int_(value).cast<std::int64_t>() : 0;
}

// Only a number is a time of the schedule: a text there counts as nothing.
[[nodiscard]] std::optional<double> TimeOf(const py::object& value) {
  if (!value || (!PyLong_Check(value.ptr()) && !PyFloat_Check(value.ptr()))) return std::nullopt;
  return Real(value);
}

// Reads the flights of a day out of the records Python has of it, and only those one deck shows: turning two thousand
// flights into rows for each look at a board would cost more than the board does.
//
// The text in the rows belongs to this reader, which holds the Python texts. It stays good when the records change
// under it, as they can while a record that is not a dict answers.
class DayReader {
 public:
  // `live`, `outcomes` and `flight_times` say by flight id what a flight does, how it ended and when it was seen where.
  DayReader(const py::object& live, const py::object& outcomes, const py::object& flight_times)
      : live_(TableIf(live)), outcomes_(TableIf(outcomes)), flight_times_(TableIf(flight_times)) {}

  // `wanted(due_s)` says whether a movement due at that time is shown.
  template <typename Wanted>
  [[nodiscard]] std::vector<models::BoardFlight> Read(const py::object& flights, const py::str& vertiport_id, Wanted&& wanted) {
    std::vector<models::BoardFlight> day;
    const py::object source = py::hasattr(flights, "values") ? py::object(flights.attr("values")()) : flights;
    if (!Truthy(source)) return day;
    const auto listed = py::reinterpret_steal<py::list>(PySequence_List(source.ptr()));  // a copy that stays as it is
    if (!listed) throw py::error_already_set();
    for (const py::handle flight : listed) {
      if (!IsRecord(flight)) continue;
      const bool leaves = Is(FieldIf(flight, names_.departure.vertiport_id), vertiport_id);
      const bool arrives = Is(FieldIf(flight, names_.arrival.vertiport_id), vertiport_id);
      if (!leaves && !arrives) continue;
      const py::object flight_id = FieldIf(flight, names_.flight_id);
      if (!Truthy(flight_id)) continue;
      models::BoardFlight found;
      ReadTimes(flight, names_.departure, found.departure);
      ReadTimes(flight, names_.arrival, found.arrival);
      const auto shown = [&](const models::BoardFlightEnd& end) {
        const std::optional<double> due = end.Due();
        return due && wanted(*due);
      };
      if (!(leaves && shown(found.departure)) && !(arrives && shown(found.arrival))) continue;
      ReadPlace(flight, names_.departure, found.departure);
      ReadPlace(flight, names_.arrival, found.arrival);
      found.flight_id = TextOf(flight_id);
      if (const py::object aircraft = FieldIf(flight, names_.aircraft_id)) found.aircraft_id = Kept(aircraft);
      found.passengers = CountOf(FieldIf(flight, names_.passengers));
      found.seats = CountOf(FieldIf(flight, names_.seats));
      if (const py::object state = EntryOf(live_, flight_id); Truthy(state)) found.live = StateFrom(state);
      found.outcome = OutcomeFrom(EntryOf(outcomes_, flight_id));
      if (const py::object times = EntryOf(flight_times_, flight_id)) found.observed = TimesFrom(times);
      day.push_back(std::move(found));
    }
    return day;
  }

 private:
  // A flight of the engine need not be a dict: whatever answers `get` is a record.
  [[nodiscard]] bool IsRecord(py::handle flight) const {
    return PyDict_Check(flight.ptr()) || PyObject_HasAttr(flight.ptr(), names_.get.ptr());
  }

  [[nodiscard]] static py::object TableIf(const py::object& table) { return Truthy(table) ? table : py::object(); }

  // `table.get(flight_id)`; nothing when it is not there or None.
  [[nodiscard]] py::object EntryOf(const py::object& table, const py::object& flight_id) const {
    if (!table) return {};
    auto entry = py::reinterpret_steal<py::object>(PyObject_CallMethodOneArg(table.ptr(), names_.get.ptr(), flight_id.ptr()));
    if (!entry) throw py::error_already_set();
    return entry.is_none() ? py::object() : entry;
  }

  [[nodiscard]] std::string_view Kept(const py::object& text) { return Text(texts_.emplace_back(text)); }
  [[nodiscard]] std::string_view TextOf(const py::object& value) { return Truthy(value) ? Kept(value) : std::string_view(); }

  static void ReadTimes(py::handle flight, const EndNames& names, models::BoardFlightEnd& end) {
    end.block_s = TimeOf(FieldIf(flight, names.block_s));
    end.runway_s = TimeOf(FieldIf(flight, names.runway_s));
  }

  void ReadPlace(py::handle flight, const EndNames& names, models::BoardFlightEnd& end) {
    end.vertiport_id = TextOf(Field(flight, names.vertiport_id));  // the deck at either end has to be there
    end.name = TextOf(FieldIf(flight, names.name));
    end.stand = TextOf(FieldIf(flight, names.stand));
    end.fato = TextOf(FieldIf(flight, names.fato));
  }

  [[nodiscard]] models::BoardFlightState StateFrom(const py::object& state) {
    models::BoardFlightState live;
    live.aircraft_id = TextOf(FieldIf(state, names_.aircraft_id));
    live.stage = models::StageOf(TextOf(FieldIf(state, names_.phase)));
    if (const py::object carrier = FieldIf(state, names_.skid_carrier); Truthy(carrier)) {
      live.carrier_phase = TextOf(FieldIf(carrier, names_.phase));
    }
    live.carrier_pending = Truthy(FieldIf(state, names_.carrier_pending));
    live.airborne = Truthy(FieldIf(state, names_.airborne));
    live.holding = Truthy(FieldIf(state, names_.holding));
    return live;
  }

  [[nodiscard]] models::BoardFlightOutcome OutcomeFrom(const py::object& outcome) const {
    if (Is(outcome, names_.in_block.ptr())) return models::BoardFlightOutcome::kInBlock;
    return Is(outcome, names_.cancelled.ptr()) ? models::BoardFlightOutcome::kCancelled : models::BoardFlightOutcome::kUnknown;
  }

  [[nodiscard]] models::ObservedFlightTimes TimesFrom(const py::object& times) const {
    const auto at = [&](const Key& kind) {
      const py::object stamp = FieldIf(times, kind);
      return stamp ? std::optional(Real(stamp)) : std::nullopt;
    };
    return {at(names_.off_block), at(names_.takeoff), at(names_.touchdown), at(names_.in_block)};
  }

  const RecordNames& names_ = Names();
  py::object live_, outcomes_, flight_times_;
  std::vector<py::object> texts_;
};

// A row of the board handed back: what the count of the people waiting reads of it. Its gate belongs to the row it
// becomes, so nothing has to be held.
[[nodiscard]] models::BoardRow RowFrom(py::handle row) {
  static const Key kDirection("direction"), kStatus("status"), kGate("gate");
  const auto says = [row](const Key& name, const char* text) { return Is(FieldIf(row, name), py::str(text)); };
  models::BoardRow read;
  read.direction = says(kDirection, NameOf(models::BoardDirection::kDeparture)) ? models::BoardDirection::kDeparture
                                                                               : models::BoardDirection::kArrival;
  for (const models::BoardStatus called : {models::BoardStatus::kBoarding, models::BoardStatus::kLate}) {
    if (says(kStatus, NameOf(called))) read.status = called;
  }
  if (const py::object gate = FieldIf(row, kGate); Truthy(gate)) read.gate = Text(gate);
  read.passengers = CountOf(FieldIf(row, Names().passengers));
  return read;
}

[[nodiscard]] py::dict WordsOf(std::initializer_list<models::BoardStatus> statuses) {
  py::dict words;
  for (const models::BoardStatus status : statuses) words[NameOf(status)] = WordOf(status);
  return words;
}

}  // namespace

AERODT_PYTHON_BINDING(terminal_board) {
  using enum models::BoardStatus;
  constexpr models::BoardWindow kWindow;
  module.attr("AHEAD_S") = static_cast<int>(kWindow.ahead_s);
  module.attr("BEHIND_S") = static_cast<int>(kWindow.behind_s);
  module.attr("BOARDING_OPENS_S") = static_cast<int>(models::kBoardBoardingOpensS);
  module.attr("LATE_S") = static_cast<int>(models::kBoardLateS);
  module.attr("DEPARTURE") = WordsOf({kScheduled, kBoarding, kTaxi, kAirborne, kLate});
  module.attr("ARRIVAL") = WordsOf({kScheduled, kApproach, kHolding, kLanding, kArrived, kLate});

  module.def("board", [](const py::object& flights, const py::object& live, const py::str& vertiport_id,
                         const py::object& now_s, std::size_t rows, double ahead_s, double behind_s) {
    const double now = py::float_(now_s);
    const models::BoardWindow window{ahead_s, behind_s, rows};
    DayReader reader(live, py::none(), py::none());
    const auto day = reader.Read(flights, vertiport_id, [&](double due_s) { return window.Shows(due_s, now); });
    return models::TerminalBoardOf(day, Text(vertiport_id), now, window).ToRecord();
  }, py::arg("flights"), py::arg("live"), py::arg("vertiport_id"), py::arg("now_s"), py::arg("rows") = kWindow.rows,
     py::arg("ahead_s") = kWindow.ahead_s, py::arg("behind_s") = kWindow.behind_s);

  module.def("day_schedule", [](const py::object& flights, const py::object& live, const py::str& vertiport_id,
                                const py::object& now_s, const py::object& outcomes, const py::object& flight_times) {
    DayReader reader(live, outcomes, flight_times);
    const auto day = reader.Read(flights, vertiport_id, [](double) { return true; });
    return models::DeckDayScheduleOf(day, Text(vertiport_id), py::float_(now_s)).ToRecord();
  }, py::arg("flights"), py::arg("live"), py::arg("vertiport_id"), py::arg("now_s"), py::arg("outcomes") = py::none(),
     py::arg("flight_times") = py::none());

  module.def("waiting_by_gate", [](const py::object& rows) {
    std::vector<models::BoardRow> read;
    if (Truthy(rows)) {
      for (const py::handle row : rows) read.push_back(RowFrom(row));
    }
    return models::WaitingByGate(read);
  }, py::arg("rows"));
}
