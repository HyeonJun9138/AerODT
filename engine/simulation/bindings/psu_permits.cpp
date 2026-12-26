// The permits for Python. A permit is one object for everybody: the sequencer's tables, the aircraft and the log of the day.
#include "aerodt/engine/simulation/psu_permits.hpp"

#include <memory>
#include <string>
#include <type_traits>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/loose_object.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using aerodt::engine::simulation::BayReservation;
using aerodt::engine::simulation::Clearance;
using contracts::ArrivalForecast;

namespace {

// Two members of a permit are records that nobody edits. Python writes a dict and gets a dict; the permit keeps a copy of
// its own, so that whoever goes on writing into that dict does not write into the permit.

void WriteAssignment(Clearance& permit, const py::object& given) {
  permit.holding_assignment.reset();
  if (!python::Truthy(given)) return;
  const auto bay = python::detail::MemberFrom<std::shared_ptr<BayReservation>>("holding_assignment", given);
  permit.holding_assignment = std::make_shared<const BayReservation>(*bay);
}

[[nodiscard]] py::object ReadAssignment(const Clearance& permit) {
  const auto& bay = permit.holding_assignment;
  if (!bay) return py::none();
  return python::SharedFace(bay, [&bay] { return py::dict(py::cast(std::make_shared<BayReservation>(*bay))); });
}

// What is not in the dict keeps its default.
void WriteForecast(Clearance& permit, const py::object& given) {
  permit.arrival_forecast.reset();
  if (!python::Truthy(given)) return;
  const py::dict row(given);
  const auto read = [&row](const char* name, auto& member) {
    using Value = std::remove_reference_t<decltype(member)>;
    if (row.contains(name) && !row[name].is_none()) member = python::detail::MemberFrom<Value>(name, row[name]);
  };
  const auto forecast = std::make_shared<ArrivalForecast>();
  std::string policy(contracts::NameOf(forecast->policy)), warning;
  read("policy", policy);
  read("group_warning_level", warning);
  forecast->policy = contracts::ArrivalSequencePolicyOf(policy);
  for (const auto level : {contracts::GroupWarning::kReserve, contracts::GroupWarning::kCritical}) {
    if (contracts::NameOf(level) == warning) forecast->group_warning = level;
  }
  read("order", forecast->order);
  read("expected_wait_s", forecast->expected_wait_s);
  read("touchdown_soc_pct", forecast->touchdown_soc_pct);
  read("direct_touchdown_soc_pct", forecast->direct_touchdown_soc_pct);
  read("touchdown_shortfall_pct", forecast->touchdown_shortfall_pct);
  read("reserve_soc_pct", forecast->reserve_soc_pct);
  read("critical_soc_pct", forecast->critical_soc_pct);
  read("expected_touchdown_s", forecast->expected_touchdown_s);
  read("pad_vacate_s", forecast->pad_vacate_s);
  read("reason", forecast->reason);
  permit.arrival_forecast = forecast;
}

[[nodiscard]] py::object ReadForecast(const Clearance& permit) {
  const auto& forecast = permit.arrival_forecast;
  if (!forecast) return py::none();
  return python::SharedFace(forecast, [&forecast] { return python::FromJson(forecast->ToRecord()); });
}

}  // namespace

AERODT_PYTHON_BINDING(psu_permits, "holding_queue") {
  py::class_<Clearance, std::shared_ptr<Clearance>> permit(module, "Clearance");
  py::list names;  // in the order of as_dict()
  const auto define = [&permit, &names](const char* name, auto member) {
    names.append(name);
    python::DefineAttribute(permit, name, member);
  };
  define("flight_id", &Clearance::flight_id);
  define("vertiport", &Clearance::vertiport);
  define("fato", &Clearance::fato);
  define("stand", &Clearance::stand);
  define("kind", &Clearance::kind);
  define("sequence", &Clearance::sequence);
  define("state", &Clearance::state);
  define("requested_s", &Clearance::requested_s);
  define("wanted_s", &Clearance::wanted_s);
  define("cleared_s", &Clearance::cleared_s);
  define("hold_s", &Clearance::hold_s);
  define("reason", &Clearance::reason);
  define("released_s", &Clearance::released_s);
  define("eta_s", &Clearance::eta_s);
  define("approach_s", &Clearance::approach_s);
  define("approach_started_s", &Clearance::approach_started_s);
  define("final_authorized_s", &Clearance::final_authorized_s);
  define("prediction_s", &Clearance::prediction_s);
  define("revision", &Clearance::revision);
  define("used_s", &Clearance::used_s);
  define("eat_s", &Clearance::eat_s);
  define("eat_revision", &Clearance::eat_revision);
  define("eat_revised_s", &Clearance::eat_revised_s);
  define("eat_moved_s", &Clearance::eat_moved_s);
  define("planned_stand", &Clearance::planned_stand);
  define("gate_revision", &Clearance::gate_revision);
  define("gate_reason", &Clearance::gate_reason);
  define("gate_release_aircraft_id", &Clearance::gate_release_aircraft_id);
  define("gate_available_s", &Clearance::gate_available_s);
  define("landing_staging", &Clearance::landing_staging);
  define("approach_mode", &Clearance::approach_mode);
  names.append("holding_assignment");
  permit.def_property("holding_assignment", &ReadAssignment, &WriteAssignment);
  define("deferred_stand", &Clearance::deferred_stand);
  names.append("arrival_forecast");
  permit.def_property("arrival_forecast", &ReadForecast, &WriteForecast);

  const auto copy = [](const Clearance& self) { return std::make_shared<Clearance>(self); };
  permit
      .def(py::init([names](const py::kwargs& given) {
        auto made = std::make_shared<Clearance>();
        const py::object self = py::cast(made);
        for (const py::handle name : names) {
          if (given.contains(name) && !given[name].is_none()) self.attr(name) = given[name];
        }
        return made;
      }))
      .def_property_readonly("holding", &Clearance::Holding)
      .def("as_dict", [names](const py::object& self) {
        py::dict members;
        for (const py::handle name : names) members[name] = self.attr(name);
        return members;
      })
      .def("__copy__", copy)
      .def("__deepcopy__", [copy](const Clearance& self, const py::dict&) { return copy(self); });
  python::AcceptLoose(permit);
}
