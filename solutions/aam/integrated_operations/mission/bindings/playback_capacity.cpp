#include "aerodt/solutions/aam/mission/playback_capacity.hpp"

#include <limits>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;

namespace {

using mission::PlaybackCapacity;
using mission::PlaybackSpeed;

// A time that was not measured is not finite, and such a heartbeat is not taken.
[[nodiscard]] double Measured(std::optional<double> seconds) {
  return seconds.value_or(std::numeric_limits<double>::quiet_NaN());
}

// [(wall time, wall s, simulated s, engine s, busy s or None)]
[[nodiscard]] py::list Beats(const PlaybackCapacity& self) {
  py::list beats;
  for (const auto& [at_s, took] : self.Beats()) {
    beats.append(py::make_tuple(at_s, took.wall_s, took.simulated_s, took.engine_s, took.busy_s));
  }
  return beats;
}

// {step: (wall time it was not kept up, what was achieved)}
[[nodiscard]] py::dict Failed(const PlaybackCapacity& self) {
  py::dict failed;
  for (const auto& [speed, at_s, achieved] : self.Failed()) failed[python::ToPython(speed)] = py::make_tuple(at_s, achieved);
  return failed;
}

}  // namespace

AERODT_PYTHON_BINDING(playback_capacity) {
  module.attr("WINDOW_S") = mission::kWindowS;
  module.attr("WARMUP_S") = mission::kWarmupS;
  module.attr("SETTLE_S") = mission::kSettleS;
  module.attr("BEHIND") = mission::kBehind;
  module.attr("LOWER_AFTER_S") = mission::kLowerAfterS;
  module.attr("RETRY_AFTER_S") = mission::kRetryAfterS;
  module.attr("GAP_S") = mission::kGapS;
  module.attr("DUTY") = mission::kDuty;
  module.attr("MAX_SLICE_S") = mission::kMaxSliceS;
  module.attr("VIEW_ENGINE_S") = mission::kViewEngineS;
  module.attr("RAISE_AFTER_S") = mission::kRaiseAfterS;
  module.attr("LEVELS") = python::ToTuple(mission::kPlaybackLevels);

  py::class_<PlaybackCapacity>(module, "PlaybackCapacity")
      .def(py::init([](const py::iterable& speeds) {
             std::vector<PlaybackSpeed> steps;
             for (const auto speed : speeds) python::Read(speed, steps.emplace_back());
             return PlaybackCapacity(std::move(steps));
           }),
           py::arg("speeds"))
      .def("reset", &PlaybackCapacity::Reset, "A new day, or the same day from its start: nothing measured yet.")
      .def("pause", &PlaybackCapacity::Pause, "The day stopped playing: the window starts again when it plays.")
      .def("observe",
           [](PlaybackCapacity& self, double now, std::optional<double> wall_s, std::optional<double> simulated_s,
              std::optional<double> engine_s, std::optional<double> busy_s, PlaybackSpeed speed) {
             self.Observe(now, {Measured(wall_s), Measured(simulated_s), Measured(engine_s), busy_s}, speed);
           },
           py::arg("now"), py::arg("wall_s"), py::arg("simulated_s"), py::arg("engine_s"), py::arg("busy_s"), py::arg("speed"),
           "One heartbeat while the day plays at `speed`.")
      .def("judged", &PlaybackCapacity::Judged, py::arg("now"),
           "Whether the speed playing has been played long enough to say how it goes.")
      .def_property_readonly("achieved", &PlaybackCapacity::Achieved,
                             "The middle heartbeat's simulated seconds per wall second over the window, or None.")
      .def("costs",
           [](const PlaybackCapacity& self) -> std::optional<std::tuple<double, double>> {
             const auto costs = self.MeasuredCosts();
             if (!costs) return std::nullopt;
             return std::tuple(costs->engine_s, costs->rest_s);
           },
           "(engine wall s per simulated s, wall s a heartbeat is busy besides the engine), or None.")
      .def("slice_for", &PlaybackCapacity::SliceFor, py::arg("speed"), py::arg("usual"),
           "Bound engine work during saturation, otherwise amortize view overhead.")
      .def("keeps_up", &PlaybackCapacity::KeepsUp, py::arg("speed"),
           "Whether `speed` would be kept up, worked out from the measured costs (None: not known).")
      .def("ceiling", &PlaybackCapacity::Ceiling, py::arg("now"),
           "The fastest level the day may be played at now, or None while nothing limits it.")
      .def("allowed", &PlaybackCapacity::Allowed, py::arg("now"),
           "The fastest of the operator's steps offered now, or None while nothing limits it.")
      .def("capacity", &PlaybackCapacity::Capacity, py::arg("now"),
           "The speed this computer is reckoned to keep up now, for the console, or None.")
      .def("limit", &PlaybackCapacity::Limit, py::arg("requested"), py::arg("current"), py::arg("now"),
           "The speed to play at `now`, given the operator's and the one playing.")
      .def_property_readonly("speeds", [](const PlaybackCapacity& self) { return python::ToTuple(self.Speeds()); })
      .def_property_readonly("levels", [](const PlaybackCapacity& self) { return python::ToTuple(self.Levels()); })
      .def_property_readonly("speed", &PlaybackCapacity::Speed)
      .def_property_readonly("since", &PlaybackCapacity::Since)
      .def_property_readonly("beats", &Beats)
      .def_property_readonly("failed", &Failed);
}
