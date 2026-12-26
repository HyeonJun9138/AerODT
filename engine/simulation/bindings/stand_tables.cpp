// The reports of the vertiports and the stand tables for Python. `by_stand` and `reserved` read like dicts by (vertiport,
// stand); what is written into them goes to the table itself, or to the operator who has the stand.
#include "aerodt/engine/simulation/stand_tables.hpp"

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_mapping.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using aerodt::engine::simulation::HeldResource;
using aerodt::engine::simulation::HoldersOf;
using aerodt::engine::simulation::IsMapping;
using aerodt::engine::simulation::LocalStandTable;
using aerodt::engine::simulation::ReportedStandTable;
using aerodt::engine::simulation::StandTable;
using aerodt::engine::simulation::VertiportResourceMonitor;
using contracts::ResourceType;
using contracts::VertiportResourceReport;

namespace {

// A vertiport or a stand that comes as a number, from a table, is known by its text. So is the None of a permit that has no
// stand yet: no stand is called so.
[[nodiscard]] std::string Name(const py::handle& value) { return py::str(value).cast<std::string>(); }

// Nothing for a kind of resource no operator reports: a question about it has the empty answer.
[[nodiscard]] std::optional<ResourceType> Reported(std::string_view name) {
  for (const ResourceType type : contracts::kResourceTypes) {
    if (contracts::NameOf(type) == name) return type;
  }
  return std::nullopt;
}

// {(vertiport, stand): who}: those who stand there, or the reservations. Every question looks at the table as it is now.
class HeldStands {
 public:
  using StandKey = LocalStandTable::StandKey;
  using Write = std::function<void(const StandKey& stand, const std::optional<std::string>& holder)>;  // none: nobody any more

  HeldStands(std::shared_ptr<const StandTable> table, bool reservations, Write write)
      : table_(std::move(table)), reservations_(reservations), write_(std::move(write)) {}

  [[nodiscard]] std::vector<HeldResource> Rows() const {
    return reservations_ ? table_->Reservations() : table_->Occupants();
  }
  [[nodiscard]] std::optional<std::string> Find(const py::object& key) const {
    py::detail::make_caster<StandKey> given;
    if (!given.load(key, false)) return std::nullopt;
    const auto [vertiport, stand] = py::detail::cast_op<StandKey>(given);
    return reservations_ ? table_->Reservation(vertiport, stand) : table_->Occupant(vertiport, stand);
  }
  [[nodiscard]] std::string At(const py::object& key) const {
    if (auto holder = Find(key)) return *std::move(holder);
    PyErr_SetObject(PyExc_KeyError, py::make_tuple(key).ptr());  // in a tuple: one alone would be taken apart
    throw py::error_already_set();
  }
  void Set(const StandKey& stand, const std::optional<std::string>& holder) const { write_(stand, holder); }
  void Erase(const py::object& key) const {
    static_cast<void>(At(key));
    write_(key.cast<StandKey>(), std::nullopt);
  }
  void Clear() const {
    for (const HeldResource& held : Rows()) write_({held.vertiport, held.resource_id}, std::nullopt);
  }

 private:
  std::shared_ptr<const StandTable> table_;
  bool reservations_;
  Write write_;
};

// Written as it is given: nobody asks whether the stand is free.
template <LocalStandTable::Holders LocalStandTable::* kHolders>
[[nodiscard]] HeldStands OfLocal(const std::shared_ptr<LocalStandTable>& table) {
  return {table, kHolders == &LocalStandTable::reserved,
          [table](const HeldStands::StandKey& stand, const std::optional<std::string>& holder) {
            if (holder) {
              ((*table).*kHolders).Set(stand, *holder);
            } else {
              ((*table).*kHolders).Erase(stand);
            }
          }};
}

[[nodiscard]] HeldStands OccupantsOf(const std::shared_ptr<ReportedStandTable>& table) {
  return {table, false, [table](const HeldStands::StandKey& stand, const std::optional<std::string>& aircraft) {
            table->Operators().ObserveOccupancy(stand.first, ResourceType::kStand, stand.second, aircraft, std::nullopt);
          }};
}

[[nodiscard]] HeldStands ReservationsOf(const std::shared_ptr<ReportedStandTable>& table) {
  return {table, true, [table](const HeldStands::StandKey& stand, const std::optional<std::string>& flight) {
            if (flight) {
              table->Reserve(stand.first, stand.second, *flight);
            } else {
              table->Operators().ReleaseReservation(stand.first, ResourceType::kStand, stand.second, std::nullopt,
                                                    std::nullopt);
            }
          }};
}

// What a dict answers, asked of the table itself (direct_mapping.hpp).
struct HeldStandsMapping {
  [[nodiscard]] static const HeldStands& Of(PyObject* self) { return py::handle(self).cast<const HeldStands&>(); }
  [[nodiscard]] static std::optional<std::string> Find(PyObject* self, PyObject* key) {
    return Of(self).Find(py::reinterpret_borrow<py::object>(key));
  }
  [[nodiscard]] static PyObject* Get(PyObject* self, PyObject* key) {
    const auto holder = Find(self, key);
    return holder ? py::str(*holder).release().ptr() : nullptr;
  }
  [[nodiscard]] static bool Has(PyObject* self, PyObject* key) { return Find(self, key).has_value(); }
  static void Set(PyObject* self, PyObject* key, PyObject* value) {
    Of(self).Set(py::handle(key).cast<HeldStands::StandKey>(), py::handle(value).cast<std::optional<std::string>>());
  }
  static bool Erase(PyObject* self, PyObject* key) {
    if (!Has(self, key)) return false;
    Of(self).Erase(py::reinterpret_borrow<py::object>(key));
    return true;
  }
  [[nodiscard]] static Py_ssize_t Size(PyObject* self) { return static_cast<Py_ssize_t>(Of(self).Rows().size()); }
  [[nodiscard]] static py::list Keys(PyObject* self) { return py::list(HoldersOf(Of(self).Rows())); }
  [[nodiscard]] static py::list Values(PyObject* self) { return py::list(HoldersOf(Of(self).Rows()).attr("values")()); }
  [[nodiscard]] static py::list Items(PyObject* self) { return py::list(HoldersOf(Of(self).Rows()).attr("items")()); }
};

void BindHeldStands(const py::module_& module) {
  py::class_<HeldStands> held(module, "HeldStands");
  const auto as_dict = [](const HeldStands& self) { return HoldersOf(self.Rows()); };
  held.def("copy", as_dict)
      .def("__copy__", as_dict)
      .def("__deepcopy__", [as_dict](const HeldStands& self, const py::dict&) { return as_dict(self); })
      .def("clear", &HeldStands::Clear);
  python::detail::AddDictBehaviour<HeldStandsMapping>(held);
}

// Python also hands over the message another program would send.
[[nodiscard]] bool Ingest(VertiportResourceMonitor& self, const py::object& given) {
  const py::object report = IsMapping(given) ? py::type::of<VertiportResourceReport>().attr("from_dict")(given) : given;
  if (!py::isinstance<VertiportResourceReport>(report)) throw py::type_error("a VertiportResourceReport is required");
  return self.Take(report.cast<std::shared_ptr<VertiportResourceReport>>());
}

}  // namespace

AERODT_PYTHON_BINDING(stand_tables, "vertiport_resources") {
  const py::arg_v at_its_own_time = py::arg("now_s") = py::none();
  using Moment = std::optional<double>;
  using Owner = std::optional<std::string>;
  py::class_<VertiportResourceMonitor, std::shared_ptr<VertiportResourceMonitor>>(module, "VertiportResourceMonitor")
      .def(py::init<>())
      .def_property_readonly("now_s", &VertiportResourceMonitor::Now)
      .def_property_readonly("mutations", &VertiportResourceMonitor::Mutations)
      .def_property_readonly("_reports", [](const VertiportResourceMonitor& self) {
        py::dict reports;
        for (const auto& [vertiport, report] : self.Reports()) {
          reports[py::str(vertiport)] = std::const_pointer_cast<VertiportResourceReport>(report);
        }
        return reports;
      })
      .def("advance", &VertiportResourceMonitor::Advance, py::arg("now_s"))
      .def("ingest", &Ingest, py::arg("report"))
      .def("clear", &VertiportResourceMonitor::Clear)
      .def("report", [](const VertiportResourceMonitor& self, const py::object& vertiport, Moment now_s) {
        return std::const_pointer_cast<VertiportResourceReport>(self.Latest(Name(vertiport), now_s));
      }, py::arg("vertiport"), at_its_own_time)
      .def("resource", [](const VertiportResourceMonitor& self, const py::object& vertiport, std::string_view kind,
                          const py::object& identifier, Moment now_s) -> py::object {
        const auto type = Reported(kind);
        const std::string port = Name(vertiport);
        const auto* const state = type ? self.Resource(port, *type, Name(identifier), now_s) : nullptr;
        if (!state) return py::none();
        const py::object report = py::cast(std::const_pointer_cast<VertiportResourceReport>(self.Latest(port, now_s)));
        return py::cast(*state, py::return_value_policy::reference_internal, report);
      }, py::arg("vertiport"), py::arg("kind"), py::arg("identifier"), at_its_own_time)
      .def("usable", [](const VertiportResourceMonitor& self, const py::object& vertiport, std::string_view kind,
                        const py::object& identifier, const std::optional<std::string>& owner, Moment now_s) {
        const auto type = Reported(kind);
        return type && self.Usable(Name(vertiport), *type, Name(identifier), owner, now_s);
      }, py::arg("vertiport"), py::arg("kind"), py::arg("identifier"), py::arg("owner") = py::none(), at_its_own_time)
      .def("occupants", [](const VertiportResourceMonitor& self, std::string_view kind, Moment now_s) {
        const auto type = Reported(kind);
        return type ? HoldersOf(self.Occupants(*type, now_s)) : py::dict();
      }, py::arg("kind"), at_its_own_time)
      .def("reservations", [](const VertiportResourceMonitor& self, std::string_view kind, Moment now_s) {
        const auto type = Reported(kind);
        return type ? HoldersOf(self.Reservations(*type, now_s)) : py::dict();
      }, py::arg("kind"), at_its_own_time);

  BindHeldStands(module);
  const py::arg vertiport("vertiport"), stand("stand"), flight("flight_id"), aircraft("aircraft_id");
  const py::arg_v whoever = py::arg("flight_id") = py::none();
  py::class_<StandTable, std::shared_ptr<StandTable>>(module, "StandTable")
      .def("occupant", [](const StandTable& self, const std::string& port, const py::object& asked) {
        return self.Occupant(port, Name(asked));
      }, vertiport, stand)
      .def("reservation", [](const StandTable& self, const std::string& port, const py::object& asked) {
        return self.Reservation(port, Name(asked));
      }, vertiport, stand)
      .def("free", [](const StandTable& self, const std::string& port, const py::object& asked, const Owner& flight_id) {
        return self.Free(port, Name(asked), flight_id);
      }, vertiport, stand, whoever)
      .def("reserve", &StandTable::Reserve, vertiport, stand, flight)
      .def("reserve_future", &StandTable::ReserveFuture, vertiport, stand, flight, py::arg("expected_departure"))
      .def("unreserve", &StandTable::Unreserve, vertiport, stand, flight)
      .def("take", &StandTable::Occupy, vertiport, stand, flight)
      .def("occupy_reserved", &StandTable::OccupyReserved, vertiport, stand, flight, aircraft)
      .def("release", &StandTable::Leave, vertiport, stand, whoever);
  py::class_<LocalStandTable, StandTable, std::shared_ptr<LocalStandTable>>(module, "StandTimeline")
      .def(py::init<>())
      .def_property_readonly("by_stand", &OfLocal<&LocalStandTable::by_stand>)
      .def_property_readonly("reserved", &OfLocal<&LocalStandTable::reserved>);
  py::class_<ReportedStandTable, StandTable, std::shared_ptr<ReportedStandTable>>(module, "ReportedStandResources")
      .def_property_readonly("by_stand", &OccupantsOf)
      .def_property_readonly("reserved", &ReservationsOf);
}
