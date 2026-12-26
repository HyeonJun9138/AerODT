#include "aerodt/engine/simulation/route_fleet.hpp"

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "route_ports.hpp"

namespace simulation = aerodt::engine::simulation;
using aerodt::communication::python::FromJson;
using aerodt::communication::python::ToJson;
using simulation::StudyAircraft;
using simulation::StudyAircraftType;
using simulation::StudyFleet;
using simulation::StudyStand;

namespace {

// Stands and aircraft belong to their fleet and Python gets them as they are, never a copy: a planner takes them out, gives
// them a model and moves them. Whoever holds one holds the fleet.
template <typename Part>
[[nodiscard]] py::object Face(Part* part, const py::handle& owner) {
  if (!part) return py::none();
  return py::cast(part, py::return_value_policy::reference_internal, owner);
}

template <typename Parts>
[[nodiscard]] py::list Faces(const Parts& parts, const py::handle& owner) {
  py::list faces;
  for (const auto& part : parts) faces.append(Face(&*part, owner));
  return faces;
}

// {vertiport: [stand]}
struct StandTable {
  py::object fleet;

  [[nodiscard]] const auto& Stands() const { return fleet.cast<const StudyFleet&>().StandsByPort(); }
};

[[nodiscard]] std::unique_ptr<StudyFleet> FleetFrom(const py::dict& network, const py::dict& traffic) {
  std::optional<std::vector<StudyAircraftType>> types;
  if (const py::object kinds = traffic["fleet"]; !kinds.is_none()) {
    types.emplace();
    for (const py::handle kind : kinds) types->push_back(StudyAircraftType::FromRecord(ToJson(kind)));
  }
  return std::make_unique<StudyFleet>(simulation::bindings::FleetPortsFrom(network), types, traffic["seats"].cast<int>(),
                                      traffic["cruise_mps"].cast<double>());
}

}  // namespace

AERODT_PYTHON_BINDING(route_fleet) {
  aerodt::communication::python::TranslateRefusals();
  py::class_<StudyStand, std::unique_ptr<StudyStand, py::nodelete>>(module, "Stand")
      .def_readonly("id", &StudyStand::id)
      .def_readonly("vertiport", &StudyStand::vertiport)
      .def_readonly("gate", &StudyStand::gate)
      .def_readwrite("free_s", &StudyStand::free_s)
      .def_property(
          "aircraft", [](const py::object& self) { return Face(self.cast<StudyStand&>().aircraft, self); },
          [](StudyStand& self, StudyAircraft* aircraft) { self.aircraft = aircraft; });
  py::class_<StudyAircraft, std::unique_ptr<StudyAircraft, py::nodelete>>(module, "Aircraft")
      .def_readonly("id", &StudyAircraft::id)
      .def_readwrite("ready_s", &StudyAircraft::ready_s)
      .def_readwrite("flights", &StudyAircraft::flights)
      .def_property(
          "kind",
          [](const StudyAircraft& self) {
            return aerodt::communication::python::SharedFace(self.type, [&] { return FromJson(self.type->ToRecord()); });
          },
          [](StudyAircraft& self, const py::dict& kind) {
            self.type = std::make_shared<const StudyAircraftType>(StudyAircraftType::FromRecord(ToJson(kind)));
          })
      .def_property(
          "stand", [](const py::object& self) { return Face(self.cast<StudyAircraft&>().stand, self); },
          [](StudyAircraft& self, StudyStand* stand) { self.stand = stand; })
      .def_property_readonly("initial_stand", [](const py::object& self) {
        return Face(const_cast<StudyStand*>(self.cast<StudyAircraft&>().initial_stand), self);
      });

  py::class_<StandTable>(module, "StandTable")
      .def("__len__", [](const StandTable& self) { return self.Stands().size(); })
      .def("__contains__", [](const StandTable& self, const std::string& port) { return self.Stands().Contains(port); })
      .def("__iter__", [](const StandTable& self) { return py::iter(py::cast(self.Stands().Keys())); })
      .def("__getitem__",
           [](const StandTable& self, const std::string& port) {
             const auto* const stands = self.Stands().Find(port);
             if (!stands) throw py::key_error(port);
             return Faces(*stands, self.fleet);
           })
      .def("values", [](const StandTable& self) {
        py::list values;
        for (const auto& [port, stands] : self.Stands()) values.append(Faces(stands, self.fleet));
        return values;
      });

  py::class_<StudyFleet>(module, "Fleet")
      .def(py::init(&FleetFrom), py::arg("network"), py::arg("traffic"))
      .def_property_readonly("stands", [](const py::object& self) { return StandTable{self}; })
      .def_property_readonly("aircraft",
                             [](const py::object& self) { return Faces(self.cast<StudyFleet&>().Aircraft(), self); })
      .def(
          "free",
          [](const py::object& self, const std::string& vp) { return Face(self.cast<StudyFleet&>().FreeStand(vp), self); },
          py::arg("vp"))
      .def(
          "candidates",
          [](const py::object& self, const std::string& vp) { return Faces(self.cast<StudyFleet&>().Candidates(vp), self); },
          py::arg("vp"))
      .def_static(
          "dispatch",
          [](const py::iterable& moves, double turnaround) {
            std::vector<simulation::StudyMove> all;
            for (const py::handle move : moves) {
              const py::object flight = move[py::int_(2)];
              all.push_back({move[py::int_(0)].cast<StudyAircraft*>(), move[py::int_(1)].cast<StudyStand*>(),
                             flight["stand_release_s"].cast<double>(), flight["at_stand_s"].cast<double>()});
            }
            StudyFleet::Dispatch(all, turnaround);
          },
          py::arg("moves"), py::arg("turnaround"))
      .def("report", &StudyFleet::ToRecord);
}
