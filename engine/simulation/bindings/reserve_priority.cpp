// Which arrivals land first because their charge runs low, for Python. The one of a traffic manager is `reserve_priority`.
#include "aerodt/engine/simulation/reserve_priority.hpp"

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;
namespace simulation = aerodt::engine::simulation;
using simulation::Clearance;
using simulation::ReservePriority;

AERODT_PYTHON_BINDING(reserve_priority, "psu_permits") {
  py::class_<ReservePriority, std::shared_ptr<ReservePriority>>(module, "ReservePriority")
      .def(py::init<>())
      .def("reset", &ReservePriority::Reset)
      .def("finish", &ReservePriority::Finish, py::arg("flight_id"))
      .def(
          "level",
          [](const ReservePriority& self, const std::string& flight_id) { return static_cast<int>(self.LevelOf(flight_id)); },
          py::arg("flight_id"))
      .def("deadline", &ReservePriority::DeadlineOf, py::arg("flight_id"))
      .def("needs_pad", &ReservePriority::NeedsPad, py::arg("flight_id"), py::arg("clear_by_s"))
      .def(
          "protects_approach",
          [](const ReservePriority& self, const Clearance* permit, bool inside_column) {
            return self.ProtectsApproach(permit, inside_column);
          },
          py::arg("permit").none(true), py::kw_only(), py::arg("inside_column"))
      .def(
          "assess",
          [](ReservePriority& self, const Clearance& permit, const py::object& observation, double now_s) -> py::object {
            const auto report = self.Assess(permit, simulation::ArrivalObservationOf(observation), now_s);
            return report ? aerodt::communication::python::FromJson(report->ToRecord()) : py::none();
          },
          py::arg("permit"), py::arg("observation"), py::arg("now"))
      .def(
          "precedence",
          [](const ReservePriority& self, const std::vector<std::shared_ptr<Clearance>>& permits, const py::dict& observations,
             double gap_s) {
            std::vector<contracts::ArrivalObservation> seen(permits.size());
            std::vector<simulation::ObservedArrival> arrivals;
            for (std::size_t at = 0; at < permits.size(); ++at) {
              const py::str owner(permits[at]->flight_id);
              if (!observations.contains(owner)) continue;
              seen[at] = simulation::ArrivalObservationOf(observations[owner]);
              arrivals.push_back({permits[at].get(), &seen[at]});
            }
            return self.Precedence(arrivals, gap_s);
          },
          py::arg("permits"), py::arg("observations"), py::arg("gap"));
}
