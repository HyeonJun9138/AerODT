#pragma once

// What the bindings of the KP-2 flights share: how one is opened and the members each has, whatever procedure it flies.

#include <cstddef>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

#include "flight_binding.hpp"

#include "aerodt/communication/python/python_wind.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// resolver(setting) -> what the screen shows, (north, east, down) and its profile and, of air that differs along the way,
// its field.
[[nodiscard]] inline VdtFlightOptions::WindResolver ResolverFrom(const py::object& resolver) {
  using namespace communication::python;
  if (resolver.is_none()) return {};
  return [resolver](const foundation::records::Json& setting) {
    const py::gil_scoped_acquire locked;
    const Items answer(resolver(FromJson(setting)));
    const Items wind(answer[1]);
    if (answer.Size() != 2 || wind.Size() < 2 || wind.Size() > 3) throw std::invalid_argument("not a resolved wind");
    const Items base(wind[0]);
    if (base.Size() != 3) throw std::invalid_argument("바람 벡터를 확인하세요.");
    return VdtFlightOptions::ResolvedWind{
        .shown = ToJson(answer[0]),
        .wind = {.base_mps = {Real(base[0]), Real(base[1]), Real(base[2])},
                 .profile = std::string(Text(wind[1])),
                 .field = WindFieldFrom(wind.Size() == 3 ? py::reinterpret_borrow<py::object>(wind[2]) : py::none())}};
  };
}

// What every KP-2 flight takes besides its aircraft, site and mission.
struct VdtFlightWords {
  std::string mode;
  py::object logger;
  py::object dynamics;
  py::object wind_resolver;
  py::object initial_wind;

  [[nodiscard]] VdtFlightOptions Options() const {
    const std::optional<PilotMode> known = PilotModeOf(mode);
    if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
    return {.flight = {.mode = *known, .log = communication::python::FlightLogFrom(logger)},
            .dynamics = communication::python::ToJson(dynamics),
            .initial_wind = communication::python::ToJson(initial_wind),
            .wind_resolver = ResolverFrom(wind_resolver)};
  }
};

[[nodiscard]] inline std::shared_ptr<engine::runtime::FlownKp2> Kp2From(const py::object& runtime) {
  return runtime.cast<std::shared_ptr<engine::runtime::FlownKp2>>();
}

[[nodiscard]] inline TestStage StageFrom(const std::string& name) {
  const std::optional<TestStage> stage = TestStageNamed(name);
  if (!stage) throw std::invalid_argument("Unknown stage of a test: " + name);
  return *stage;
}

template <typename Flight>
void DefineVdtFlight(py::class_<PythonFlight<Flight>>& type) {
  using Held = PythonFlight<Flight>;
  using communication::python::FromJson;
  using communication::python::ToJson;
  DefineFlight(type);
  type.def_property_readonly("ceiling_m", [](const Held& self) { return self.flight->CeilingM(); })
      .def_property_readonly("armed_test", [](const Held& self) { return self.flight->TestRuns(); })
      .def_property_readonly("test_phase", [](const Held& self) { return NameOf(self.flight->Stage()); })
      .def_property_readonly("metrics", [](const Held& self) { return FromJson(self.flight->Metrics().ToRecord()); })
      .def_property_readonly("failure_reason",
                             [](const Held& self) {
                               const auto failure = self.flight->Failure();
                               return failure ? py::object(py::cast(NameOf(*failure))) : py::object(py::none());
                             })
      .def_property_readonly("cruise_requested", [](const Held& self) { return self.flight->CruiseRequested(); })
      .def_property_readonly("wind_target", [](const Held& self) { return FromJson(self.flight->WindTarget()); })
      .def_property(
          "extra_presets", [](const Held& self) { return FromJson(self.flight->ExtraPresets()); },
          [](Held& self, const py::object& presets) { self.flight->SetExtraPresets(ToJson(presets).AsRecord()); })
      .def(
          "apply_tuning",
          [](Held& self, const std::optional<std::string>& name, const py::object& preset) {
            self.flight->ApplyTuning(name, ToJson(preset));
          },
          py::arg("name"), py::arg("preset"))
      .def("cruise_mps", [](const Held& self) { return self.flight->CruiseMps(); })
      .def("braking_mps2", [](const Held& self) { return self.flight->BrakingMps2(); })
      // For the tests.
      .def(
          "_continue_at",
          [](Held& self, const std::string& stage, std::size_t leg) { self.flight->ContinueAt(StageFrom(stage), leg); },
          py::arg("stage"), py::arg("leg") = 0);
}

}  // namespace aerodt::solutions::aam::flight_simulation
