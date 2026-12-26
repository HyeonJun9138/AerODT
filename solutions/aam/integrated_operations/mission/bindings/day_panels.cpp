// The panels of a day for whoever has an engine and no session: the physical fleet, which stands still while it is asked, and
// the tests. The session asks for them in its own lock (played_day.cpp).
#include "day_panels.hpp"

#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using aerodt::engine::simulation::AircraftPtr;
using aerodt::engine::simulation::ScenarioEngine;
using aerodt::foundation::records::Json;

namespace {

// The rows of a fleet, and the Python engine they are of.
struct FleetRowsFace {
  FleetRowsFace(py::object engine, const py::object& states) : owner(std::move(engine)) {
    ScenarioEngine* const native = mission::NativeEngineOf(owner);
    if (!native) mission::ThrowNoNativeEngine();
    if (states.is_none()) {
      rows = std::make_unique<mission::FleetRows>(*native);
      return;
    }
    std::vector<Json> read;
    for (const py::handle state : states) read.push_back(python::ToJson(state));
    rows = std::make_unique<mission::FleetRows>(*native, std::move(read));
  }

  py::object owner;
  std::unique_ptr<mission::FleetRows> rows;
};

template <typename Ask>
[[nodiscard]] py::object Asked(Ask&& ask) {
  Json answer;
  {
    const py::gil_scoped_release unlocked;
    answer = Json(ask());
  }
  return python::FromJson(answer);
}

}  // namespace

AERODT_PYTHON_BINDING(day_panels, "scenario_engine", "scenario_state") {
  py::class_<mission::DeckPeople, std::shared_ptr<mission::DeckPeople>>(
      module, "DeckPeople", "What the panel of the passengers remembers from one question to the next. A day has one.")
      .def(py::init<>());

  py::class_<FleetRowsFace>(module, "FleetRows", "The aircraft of an engine at one moment; `states` are its rows, if somebody has read them.")
      .def(py::init<py::object, const py::object&>(), py::arg("engine"), py::arg("states") = py::none())
      .def("panel", [](const FleetRowsFace& self, const std::string& name, const std::string& id, const std::string& state,
                       mission::DeckPeople* people) {
        const mission::Panel panel = mission::PanelOf(name);
        return Asked([&] {
          mission::DeckPeople own;
          return mission::AnswerOf(panel, *self.rows, people ? *people : own, id, state);
        });
      }, py::arg("name"), py::arg("id") = "", py::arg("state") = "", py::arg("people") = nullptr)
      .def("movement", [](const FleetRowsFace& self, const AircraftPtr& aircraft, const std::string& vertiport_id) {
        return Asked([&] { return mission::Movement(*self.rows, aircraft, vertiport_id); });
      }, py::arg("aircraft").none(false), py::arg("vertiport_id"))
      .def("gathering", [](const FleetRowsFace& self, mission::DeckPeople& people, double now_s) {
        return Asked([&] { return mission::Gathering(self.rows->Engine(), people, now_s); });
      }, py::arg("people"), py::arg("now_s"))
      .def("ground_crew", [](const FleetRowsFace& self, mission::DeckPeople& people, double now_s) {
        return Asked([&] { return mission::GroundCrewRows(self.rows->Engine(), people, now_s); });
      }, py::arg("people"), py::arg("now_s"));
}
