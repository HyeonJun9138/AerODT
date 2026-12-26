#include "aerodt/engine/simulation/route_surface.hpp"

#include <string>

#include "route_claims.hpp"
#include "route_ports.hpp"

namespace simulation = aerodt::engine::simulation;
using simulation::TaxiSurface;

AERODT_PYTHON_BINDING(route_surface, "route_airspace") {  // the calendars of its claims
  module.def("gate_ids", &simulation::bindings::StandNamesOf, py::arg("port"));
  py::class_<TaxiSurface>(module, "Surface")
      .def(py::init([](const py::dict& port, double speed) {
             return std::make_unique<TaxiSurface>(simulation::bindings::PortWithDeck(port), speed);
           }),
           py::arg("port"), py::arg("speed"))
      .def_property_readonly("kind", [](const TaxiSurface& self) { return NameOf(self.Model()); })
      .def_property_readonly("single_pad", &TaxiSurface::HasSinglePad)
      .def(
          "path",
          [](const py::object& self, const std::string& start, const std::string& end) -> py::object {
            const simulation::TimedTaxi* const taxi = self.cast<TaxiSurface&>().Path(start, end);
            if (!taxi) return py::none();
            py::list points;
            for (const aerodt::models::EastNorth& point : taxi->points) {
              py::list place;
              place.append(point.east_m);
              place.append(point.north_m);
              points.append(std::move(place));
            }
            py::dict record;
            record["duration"] = taxi->duration_s;
            record["clear"] = taxi->clear_s;
            record["points"] = std::move(points);
            record["claims"] = simulation::bindings::ClaimRecords(taxi->claims, self);
            return record;
          },
          py::arg("start"), py::arg("end"));
}
