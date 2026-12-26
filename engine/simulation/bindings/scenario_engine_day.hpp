#pragma once

// The methods of scenario_engine.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineDayMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  using communication::python::detail::RememberReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  engine.def("reset", [](const py::object& self) {  // the engine itself, so that calls can be chained
    auto& set_back = self.cast<ReplaceableEngine&>();
    set_back.CheckThread();
    set_back.Reset();
    return self;
  });
  DefineReplaceable(engine, methods, "close", &ScenarioEngine::Close);
  // Python reads the layout as it was drawn: the caller's own dict, an empty one for a port nobody has placed.
  RememberReplaceable(engine, "_layout");
  engine.def("_layout", [](const ReplaceableEngine& self, const py::object& vertiport_id) -> py::object {
    self.CheckThread();
    const py::object port = self.vertiports_slot.Given().attr("get")(vertiport_id);
    if (!communication::python::Truthy(port)) return py::dict();
    const py::object layout = port.attr("get")("layout");
    return communication::python::Truthy(layout) ? layout : py::dict();
  }, py::arg("vertiport_id"));
  DefineMethod(engine, "_stands_of", &ScenarioEngine::StandsOf, py::arg("vertiport_id"));
  DefineMethod(engine, "_same_fato", &ScenarioEngine::SameFato, py::arg("vertiport_id"), py::arg("first"), py::arg("second"));
}

}  // namespace aerodt::engine::simulation
