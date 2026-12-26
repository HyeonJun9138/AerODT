#include "aerodt/solutions/aam/mission/vertiport_operator.hpp"

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/report_listener.hpp"

namespace contracts = aerodt::engine::contracts;
namespace mission = aerodt::solutions::aam::mission;

namespace {

using namespace aerodt::communication::python;
using aerodt::foundation::records::MissingField;
using contracts::ResourceType;
using mission::VertiportOperator;
using mission::VertiportOperators;

// A port, a flight or an aircraft that comes as a number, from a table, is known by its text.
[[nodiscard]] std::string Name(const py::handle& value) { return py::str(value).cast<std::string>(); }
[[nodiscard]] std::optional<std::string> NameIfAny(const py::handle& value) {
  return value.is_none() ? std::nullopt : std::optional(Name(value));
}
// What int() and float() make of it.
[[nodiscard]] std::optional<std::int64_t> WholeIfAny(const py::object& value) {
  return value.is_none() ? std::nullopt : std::optional(py::int_(value).cast<std::int64_t>());
}
[[nodiscard]] std::optional<double> RealIfAny(const py::object& value) {
  return value.is_none() ? std::nullopt : std::optional(py::float_(value).cast<double>());
}

[[nodiscard]] std::optional<ResourceType> KindOf(const py::handle& kind) {
  for (const ResourceType type : contracts::kResourceTypes) {
    if (contracts::NameOf(type) == Name(kind)) return type;
  }
  return std::nullopt;
}

struct Place {
  ResourceType type;
  std::string id;
};
// One that is not there is the first thing a command is refused for.
[[nodiscard]] Place PlaceAt(const VertiportOperator& facility, const py::handle& kind, const py::handle& identifier) {
  const auto type = KindOf(kind);
  if (!type) throw MissingField("unknown " + Name(kind) + " resource " + facility.VertiportId() + "/" + Name(identifier));
  return {facility.Find(*type, Name(identifier)).resource_type, Name(identifier)};
}

[[nodiscard]] py::object Told(const VertiportOperator::Report& report) {
  return py::cast(std::const_pointer_cast<contracts::VertiportResourceReport>(report));  // None for no report
}

template <typename Command>
[[nodiscard]] py::tuple ToldByAll(const VertiportOperators& operators, const Command& command) {
  py::list reports;
  for (const auto& [name, facility] : operators.All()) {
    if (const VertiportOperator::Report report = command(*facility)) reports.append(Told(report));
  }
  return py::tuple(reports);
}

void ReadIdentifiers(const py::object& layout, const char* field, std::vector<std::string>& identifiers) {
  const py::object listed = layout.attr("get")(field);
  if (!Truthy(listed)) return;
  for (const py::handle item : py::iter(listed)) {
    const py::object identifier = item.attr("get")("id");
    if (Truthy(identifier)) identifiers.push_back(Name(identifier));
  }
}

[[nodiscard]] mission::VertiportFacility FacilityOf(const py::object& vertiport_id, const py::object& layout) {
  mission::VertiportFacility facility;
  if (Truthy(vertiport_id)) facility.vertiport_id = Name(vertiport_id);
  if (!Truthy(layout)) return facility;
  ReadIdentifiers(layout, "fatos", facility.fatos);
  ReadIdentifiers(layout, "gates", facility.stands);
  ReadIdentifiers(layout, "chargers", facility.chargers);
  return facility;
}

[[nodiscard]] std::shared_ptr<VertiportOperators> OperatorsOf(const py::object& vertiports, const py::object& report_ttl_s) {
  std::vector<mission::VertiportFacility> facilities;
  for (const py::handle record : py::iter(vertiports)) {
    const py::object identifier = record.attr("get")("id");
    if (Truthy(identifier)) facilities.push_back(FacilityOf(identifier, record.attr("get")("layout")));
  }
  return std::make_shared<VertiportOperators>(facilities, py::float_(report_ttl_s).cast<double>());
}

// The offers are the engine's dicts; what comes back is one of them, or a copy of it with the reason for the user.
[[nodiscard]] py::object Recommend(const py::object& offers, bool needs_charge, bool wants_charge, int reserve_arrivals) {
  static const Key kStand("stand"), kExitAccess("exit_access"), kCharger("charger_id");
  const Items given(offers);
  if (given.Size() == 0) throw py::index_error("list index out of range");
  std::vector<contracts::ArrivalGateOffer> known(given.Size());
  for (std::size_t i = 0; i < known.size(); ++i) {
    known[i].stand = Name(Field(given[i], kStand));
    const py::object exit_access = Field(given[i], kExitAccess);
    const Items access(exit_access);
    known[i].exit_access = {Truthy(access[0]), Real(access[1])};
    known[i].charger_id = NameIfAny(Field(given[i], kCharger));
  }
  const contracts::ArrivalGateChoice choice =
      VertiportOperator::RecommendArrivalGate(known, needs_charge, wants_charge, reserve_arrivals);
  const py::handle chosen = given[choice.offer];
  if (choice.service_reason.empty()) return py::reinterpret_borrow<py::object>(chosen);
  py::dict told;
  if (PyDict_Update(told.ptr(), chosen.ptr()) != 0) throw py::error_already_set();
  told["service_reason"] = choice.service_reason;
  return told;
}

// ---- the commands, the same for one operator and for the directory of all

py::object SetOperationalState(VertiportOperator& facility, const py::object& kind, const py::object& identifier,
                               const py::object& state, const py::object& now_s) {
  const Place place = PlaceAt(facility, kind, identifier);
  return Told(facility.SetOperationalState(place.type, place.id, contracts::OperationalStateOf(Name(state)), RealIfAny(now_s)));
}

py::object ObserveOccupancy(VertiportOperator& facility, const py::object& kind, const py::object& identifier,
                            const py::object& occupant_id, const py::object& now_s) {
  const Place place = PlaceAt(facility, kind, identifier);
  return Told(facility.ObserveOccupancy(place.type, place.id, NameIfAny(occupant_id), RealIfAny(now_s)));
}

py::object Reserve(VertiportOperator& facility, const py::object& kind, const py::object& identifier, const py::object& flight_id,
                   const py::object& expected_occupant, const py::object& expected_revision, const py::object& now_s) {
  const Place place = PlaceAt(facility, kind, identifier);
  return Told(facility.Reserve(place.type, place.id, Name(flight_id), NameIfAny(expected_occupant),
                               WholeIfAny(expected_revision), RealIfAny(now_s)));
}

py::object ReleaseReservation(VertiportOperator& facility, const py::object& kind, const py::object& identifier,
                              const py::object& flight_id, const py::object& now_s) {
  const Place place = PlaceAt(facility, kind, identifier);
  return Told(facility.ReleaseReservation(place.type, place.id, NameIfAny(flight_id), RealIfAny(now_s)));
}

py::object OccupyReserved(VertiportOperator& facility, const py::object& kind, const py::object& identifier,
                          const py::object& flight_id, const py::object& occupant_id, const py::object& expected_revision,
                          const py::object& now_s) {
  const Place place = PlaceAt(facility, kind, identifier);
  return Told(facility.OccupyReserved(place.type, place.id, NameIfAny(flight_id), Name(occupant_id),
                                      WholeIfAny(expected_revision), RealIfAny(now_s)));
}

[[nodiscard]] py::tuple ResourceIds(const VertiportOperator& facility, const py::object& kind) {
  const auto type = KindOf(kind);
  return type ? py::tuple(py::cast(facility.ResourceIds(*type))) : py::tuple();
}

// The same command for the operator of a port.
template <typename Result, typename... Arguments>
auto At(Result (*command)(VertiportOperator&, Arguments...)) {
  return [command](VertiportOperators& self, const py::object& vertiport_id, Arguments... arguments) {
    return command(*self.Operator(Name(vertiport_id)), arguments...);
  };
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_operator, "vertiport_resources", "vertiport_operator_seat") {
  module.attr("REPORT_TTL_S") = mission::kReportTtlS;
  module.attr("HEARTBEAT_S") = mission::kHeartbeatS;
  const py::arg_v at_its_own_time = py::arg("now_s") = py::none();
  const py::arg_v any_revision = py::arg("expected_revision") = py::none();

  py::class_<VertiportOperator, std::shared_ptr<VertiportOperator>>(module, "VertiportOperator",
                                                                    "Resource authority for one and only one vertiport.")
      .def(py::init([](const py::object& vertiport_id, const py::object& layout, const py::object& operator_id,
                       const py::object& report_ttl_s) {
             return std::make_shared<VertiportOperator>(FacilityOf(vertiport_id, layout),
                                                        Truthy(operator_id) ? Name(operator_id) : std::string(),
                                                        py::float_(report_ttl_s).cast<double>());
           }),
           py::arg("vertiport_id"), py::arg("layout"), py::kw_only(), py::arg("operator_id") = py::none(),
           py::arg("report_ttl_s") = mission::kReportTtlS)
      .def_property_readonly("vertiport_id", &VertiportOperator::VertiportId)
      .def_property_readonly("operator_id", &VertiportOperator::OperatorId)
      .def_property_readonly("report_ttl_s", &VertiportOperator::ReportTtlS)
      .def("resource_ids", &ResourceIds, py::arg("kind"))
      .def("subscribe",
           [](VertiportOperator& self, py::object listener) {
             self.Subscribe(std::make_shared<PythonReportListener>(std::move(listener)));
           },
           py::arg("listener"))
      .def("report", [](VertiportOperator& self, const py::object& now_s) { return Told(self.Publish(RealIfAny(now_s))); },
           at_its_own_time)
      .def("heartbeat", [](VertiportOperator& self, double now_s) { return Told(self.Heartbeat(now_s)); }, py::arg("now_s"))
      .def("reset_observations", [](VertiportOperator& self, double now_s) { return Told(self.ResetObservations(now_s)); },
           py::arg("now_s") = 0.0)
      .def("recommend_arrival_gate",
           [](const VertiportOperator&, const py::object& offers, bool needs_charge, bool wants_charge, int reserve_arrivals) {
             return Recommend(offers, needs_charge, wants_charge, reserve_arrivals);
           },
           py::arg("offers"), py::kw_only(), py::arg("needs_charge"), py::arg("wants_charge"), py::arg("reserve_arrivals"))
      .def("set_operational_state", &SetOperationalState, py::arg("kind"), py::arg("identifier"), py::arg("state"), py::kw_only(),
           at_its_own_time)
      .def("observe_occupancy", &ObserveOccupancy, py::arg("kind"), py::arg("identifier"), py::arg("occupant_id"), py::kw_only(),
           at_its_own_time)
      .def("reserve", &Reserve, py::arg("kind"), py::arg("identifier"), py::arg("flight_id"), py::kw_only(),
           py::arg("expected_occupant") = py::none(), any_revision, at_its_own_time)
      .def("release_reservation", &ReleaseReservation, py::arg("kind"), py::arg("identifier"), py::arg("flight_id") = py::none(),
           py::kw_only(), at_its_own_time)
      .def("occupy_reserved", &OccupyReserved, py::arg("kind"), py::arg("identifier"), py::arg("flight_id"),
           py::arg("occupant_id"), py::kw_only(), any_revision, at_its_own_time);

  // Its Python face is the class in vertiport_operator.py, which passes every argument on in this order.
  py::class_<VertiportOperators, contracts::VertiportOperatorSeat, std::shared_ptr<VertiportOperators>>(module, "VertiportOperators")
      .def(py::init(&OperatorsOf), py::arg("vertiports"), py::arg("report_ttl_s"))
      .def("operator", [](const VertiportOperators& self, const py::object& vertiport_id) {
        return self.Operator(Name(vertiport_id));
      })
      .def("subscribe", [](VertiportOperators& self, py::object listener) {
        self.Subscribe(std::make_shared<PythonReportListener>(std::move(listener)));
      })
      .def("publish_all", [](const VertiportOperators& self, const py::object& given) {
        return ToldByAll(self, [now_s = RealIfAny(given)](VertiportOperator& facility) { return facility.Publish(now_s); });
      })
      .def("heartbeat", [](const VertiportOperators& self, double now_s) {
        return ToldByAll(self, [now_s](VertiportOperator& facility) { return facility.Heartbeat(now_s); });
      })
      .def("reset_observations", [](const VertiportOperators& self, double now_s) {
        return ToldByAll(self, [now_s](VertiportOperator& facility) { return facility.ResetObservations(now_s); });
      })
      .def("resource_ids", [](const VertiportOperators& self, const py::object& vertiport_id, const py::object& kind) {
        return ResourceIds(*self.Operator(Name(vertiport_id)), kind);
      })
      .def("recommend_arrival_gate", [](const VertiportOperators& self, const py::object& vertiport_id, const py::object& offers,
                                        bool needs_charge, bool wants_charge, int reserve_arrivals) {
        static_cast<void>(self.Operator(Name(vertiport_id)));  // KeyError for an unknown port
        return Recommend(offers, needs_charge, wants_charge, reserve_arrivals);
      })
      .def("set_operational_state", At(&SetOperationalState))
      .def("observe_occupancy", At(&ObserveOccupancy))
      .def("reserve", At(&Reserve))
      .def("release_reservation", At(&ReleaseReservation))
      .def("occupy_reserved", At(&OccupyReserved));
}
