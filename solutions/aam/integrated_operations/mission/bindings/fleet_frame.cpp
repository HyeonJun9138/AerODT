// Rows of `states()` as the entities of the wire: for whoever has changed them, and for one aircraft at a time.
#include "aerodt/solutions/aam/mission/fleet_frame.hpp"

#include <memory>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/live_entities_face.hpp"
#include "aircraft_rows.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using aerodt::engine::simulation::AircraftNow;
using aerodt::engine::simulation::ScenarioEngine;

namespace {

[[nodiscard]] std::shared_ptr<python::EntitiesFace> FrameOf(double time_s, double epoch_s, const py::iterable& rows,
                                                            ScenarioEngine& engine) {
  std::vector<AircraftNow> aircraft;
  for (const py::handle row : rows) aircraft.push_back(mission::ReadAircraftAndDeck(row, engine));
  std::shared_ptr<const mission::FleetFrame> frame;
  {
    const py::gil_scoped_release unlocked;
    frame = std::make_shared<const mission::FleetFrame>(time_s, epoch_s, std::move(aircraft));
  }
  return std::make_shared<python::EntitiesFace>(std::move(frame));
}

}  // namespace

AERODT_PYTHON_BINDING(fleet_frame, "live_entities", "scenario_engine") {
  module.def("frame_of", &FrameOf, "The finished entities of rows of `states()`.",
             py::arg("time_s"), py::arg("epoch_s"), py::arg("rows"), py::arg("engine"));
  module.def("entity_of", [](const py::object& row, double epoch_s, ScenarioEngine& engine) {
    return mission::ToEntity(mission::ReadAircraftAndDeck(row, engine), epoch_s);
  }, py::arg("row"), py::arg("epoch_s"), py::arg("engine"));
}
