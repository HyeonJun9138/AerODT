// The claims of the terminal airspace for Python: a flight is a dict, claims are a live table by (flight, 'departure').
#include "aerodt/engine/simulation/terminal_reservations.hpp"

#include <memory>
#include <string>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "terminal_casters.hpp"

namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using simulation::Route;
using simulation::TerminalBlocker;
using simulation::TerminalClaim;
using simulation::TerminalClaimKey;
using simulation::TerminalMovement;
using simulation::TerminalOperation;
using simulation::TerminalReservations;

namespace {

[[nodiscard]] TerminalOperation OperationOf(const py::handle& kind) { return simulation::PadOperationOf(python::Text(kind)); }

// A flight has both ends; which one counts depends on the operation.
struct EndNames {
  python::Key vertiport;
  python::Key fato;
};
[[nodiscard]] const EndNames& EndOf(TerminalOperation operation) {
  static const EndNames departure{python::Key("origin"), python::Key("departure_fato")};
  static const EndNames arrival{python::Key("destination"), python::Key("arrival_fato")};
  return operation == TerminalOperation::kDeparture ? departure : arrival;
}
[[nodiscard]] TerminalMovement MovementOf(const py::handle& flight, TerminalOperation operation) {
  static const python::Key kFlightId("flight_id");
  const EndNames& end = EndOf(operation);
  TerminalMovement movement;
  movement.operation = operation;
  movement.vertiport = python::Text(python::Field(flight, end.vertiport));
  movement.fato = simulation::TextIf(python::Field(flight, end.fato));
  movement.flight_id = python::Text(python::Field(flight, kFlightId));
  return movement;
}
[[nodiscard]] py::dict FlightOf(const TerminalMovement& movement) {
  const EndNames& end = EndOf(movement.operation);
  py::dict flight;
  flight["flight_id"] = movement.flight_id;
  flight[py::handle(end.vertiport.ptr())] = movement.vertiport;
  flight[py::handle(end.fato.ptr())] = movement.fato;
  return flight;
}

// Python knows a shared route as the one object it made for it.
[[nodiscard]] py::object FaceOf(const std::shared_ptr<const Route>& route) {
  return py::cast(std::const_pointer_cast<Route>(route));
}

}  // namespace

namespace pybind11::detail {

template <>
struct type_caster<TerminalClaimKey> {
  PYBIND11_TYPE_CASTER(TerminalClaimKey, const_name("tuple[str, str]"));

  bool load(handle source, bool) {
    if (!source || !PyTuple_Check(source.ptr()) || PyTuple_GET_SIZE(source.ptr()) != 2) return false;
    const handle flight = PyTuple_GET_ITEM(source.ptr(), 0), kind = PyTuple_GET_ITEM(source.ptr(), 1);
    if (!PyUnicode_Check(flight.ptr()) || !PyUnicode_Check(kind.ptr())) return false;
    value = {std::string(python::Text(flight)), OperationOf(kind)};
    return true;
  }
  static handle cast(const TerminalClaimKey& key, return_value_policy, handle) {
    return pybind11::make_tuple(key.flight_id, std::string(simulation::NameOf(key.operation))).release();
  }
};

}  // namespace pybind11::detail

namespace {

using Conflicts = std::vector<TerminalBlocker>;
using SharedRoute = std::shared_ptr<const Route>;

class ReplaceableTerminalReservations final : public TerminalReservations, public python::HoldsPython {
 public:
  using TerminalReservations::TerminalReservations;
  enum Method { kBlockers, kAcquire };
  static constexpr auto kClaims = &ReplaceableTerminalReservations::claims_;  // the live table for Python

  [[nodiscard]] bool IsPython() const override { return methods.Any(); }

  [[nodiscard]] Conflicts Blockers(const TerminalMovement& movement, const SharedRoute& route) const override {
    return Ask(kBlockers, movement, route, [&] { return TerminalReservations::Blockers(movement, route); });
  }
  Conflicts Acquire(const TerminalMovement& movement, const SharedRoute& route) override {
    return Ask(kAcquire, movement, route, [&] { return TerminalReservations::Acquire(movement, route); });
  }
  // As Python asks: the program's own answers, also while a test has put another in their place.
  [[nodiscard]] Conflicts OwnBlockers(const py::object& flight, const std::shared_ptr<Route>& route,
                                      const py::object& kind) const {
    if (!rules.enabled) return {};
    return TerminalReservations::Blockers(MovementOf(flight, OperationOf(kind)), route);
  }
  Conflicts OwnAcquire(const py::object& flight, const std::shared_ptr<Route>& route, const py::object& kind) {
    return TerminalReservations::Acquire(MovementOf(flight, OperationOf(kind)), route);
  }

  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  python::Replacements methods{"blockers", "acquire"};

 private:
  template <typename Native>
  [[nodiscard]] Conflicts Ask(Method method, const TerminalMovement& movement, const SharedRoute& route,
                              const Native& native) const {
    if (!methods.Any()) return native();
    const py::gil_scoped_acquire lock;
    return methods.Call<Conflicts>(method, *this, native, FlightOf(movement), FaceOf(route),
                                   std::string(simulation::NameOf(movement.operation)));
  }
};

using Reservations = ReplaceableTerminalReservations;
using ReservationsClass = py::class_<Reservations, TerminalReservations, std::shared_ptr<Reservations>>;

// Python reads and writes the rules on the reservations themselves.
template <typename Value>
void AddRule(ReservationsClass& reservations, const char* name, Value simulation::TerminalRules::* rule) {
  reservations.def_property(name, [rule](const Reservations& self) { return self.rules.*rule; },
                            [rule](Reservations& self, Value value) { self.rules.*rule = value; });
}

}  // namespace

AERODT_PYTHON_BINDING(terminal_reservations, "mission_phases") {
  python::RecordClass<TerminalClaim>(module, "TerminalClaim")
      .SharedOrNone("route", &TerminalClaim::route)
      .Field("vertiport", &TerminalClaim::vertiport)
      .Nullable("fato", &TerminalClaim::fato);
  python::BindTable<TerminalClaim, TerminalClaimKey>(module, "TerminalClaimTable")
      .def("__setitem__", [](const TerminalReservations::Claims&, const TerminalClaimKey&, const py::none&) {
        throw py::type_error("a claim is a record, not None");
      }, py::prepend());

  // What the engine in C++ takes and shares: the claims that Python made, whatever their class is there.
  py::class_<TerminalReservations, std::shared_ptr<TerminalReservations>>(module, "TerminalReservationsBase");
  ReservationsClass reservations(module, "TerminalReservations", python::CollectsCycles<Reservations>());
  python::DefineAttribute(reservations, "claims", Reservations::kClaims);
  reservations.def(py::init([](double horizontal_m, double vertical_m, const py::object& enabled, const py::object& mixed,
                               const py::object& distinct) {
                     return std::make_shared<Reservations>(simulation::TerminalRules{
                         horizontal_m, vertical_m, python::Truthy(enabled), python::Truthy(mixed), python::Truthy(distinct)});
                   }),
                   py::arg("horizontal_m"), py::arg("vertical_m"), py::arg("enabled") = true, py::kw_only(),
                   py::arg("assume_mixed_separated") = false, py::arg("assume_distinct_fatos_separated") = false)
      .def_readwrite("blockers_limit", &Reservations::blockers_limit)
      .def_readwrite("geometry_limit", &Reservations::geometry_limit)
      .def("overlap", [](const Reservations& self, const Route& route, const py::object& kind, const Route& other,
                         const py::object& other_kind) -> py::object {
        const auto conflict = self.Overlap(route, OperationOf(kind), other, OperationOf(other_kind));
        return conflict ? python::FromJson(conflict->ToRecord()) : py::none();
      }, py::arg("route"), py::arg("kind"), py::arg("other"), py::arg("other_kind"))
      .def("release", [](Reservations& self, const std::string& flight_id, const py::object& kind) {
        return self.Release(flight_id, OperationOf(kind));
      }, py::arg("flight_id"), py::arg("kind"));
  python::DefineReplaceable(reservations, &Reservations::methods, "blockers", &Reservations::OwnBlockers, py::arg("flight"),
                            py::arg("route").none(false), py::arg("kind"));
  python::DefineReplaceable(reservations, &Reservations::methods, "acquire", &Reservations::OwnAcquire, py::arg("flight"),
                            py::arg("route").none(false), py::arg("kind"));
  using simulation::TerminalRules;
  AddRule(reservations, "horizontal_m", &TerminalRules::horizontal_m);
  AddRule(reservations, "vertical_m", &TerminalRules::vertical_m);
  AddRule(reservations, "enabled", &TerminalRules::enabled);
  AddRule(reservations, "assume_mixed_separated", &TerminalRules::assume_mixed_separated);
  AddRule(reservations, "assume_distinct_fatos_separated", &TerminalRules::assume_distinct_fatos_separated);
  python::AddReplaceableMethods(reservations, &Reservations::methods);
}
