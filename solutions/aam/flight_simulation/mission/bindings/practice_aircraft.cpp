#include "aerodt/solutions/aam/flight_simulation/practice_aircraft.hpp"

#include <memory>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using WindVelocity = PracticeAircraft::WindVelocity;

namespace {

[[nodiscard]] py::dict RecordOf(const PracticeAircraft::State& state) {
  DictWriter record;
  state.report->WriteTo(record);
  return record.Record();
}

[[nodiscard]] WindVelocity WindFrom(const py::object& ned) {
  const Items parts(ned);
  if (parts.Size() != 3) throw std::invalid_argument("바람 설정을 확인하세요.");
  return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
}

[[nodiscard]] py::tuple TupleOf(const WindVelocity& wind) { return py::make_tuple(wind[0], wind[1], wind[2]); }

// An aircraft whose wind cannot change says nothing about it, as whoever flies it asks first.
[[nodiscard]] aerodt::engine::contracts::AircraftWind WindOf(const PracticeAircraft& aircraft, const char* name) {
  auto wind = aircraft.Wind();
  if (!wind) throw py::attribute_error(name);
  return std::move(*wind);
}

}  // namespace

// The lock of Python stays taken during a step, as in the bindings of the runtimes that are flown here: a step is shorter than
// getting the lock back while another thread calculates.
AERODT_PYTHON_BINDING(practice_aircraft, "velocity_runtime", "flown_kp2", "multirotor_runtime", "manual_runtime",
                      "vehicle_flight_models") {
  using aerodt::engine::contracts::VelocityRuntime;
  py::class_<PracticeAircraft, VelocityRuntime, std::shared_ptr<PracticeAircraft>>(module, "PracticeAircraft")
      .def("observe", [](PracticeAircraft& self) { return RecordOf(self.Observe()); })
      .def(
          "step",
          [](PracticeAircraft& self, double north_mps, double east_mps, double climb_mps, double yaw_rate_deg_s, double elapsed_s) {
            return RecordOf(self.Step({north_mps, east_mps, climb_mps, yaw_rate_deg_s}, elapsed_s));
          },
          py::arg("north_mps"), py::arg("east_mps"), py::arg("climb_mps"), py::arg("yaw_rate_deg_s"), py::arg("elapsed_s"))
      .def_property_readonly("live_wind", &PracticeAircraft::HasLiveWind)
      .def_property_readonly("wind_ned_mps",
                             [](const PracticeAircraft& self) { return TupleOf(WindOf(self, "wind_ned_mps").ned_mps); })
      .def_property_readonly("local_wind_ned_mps",
                             [](const PracticeAircraft& self) {
                               const auto wind = WindOf(self, "local_wind_ned_mps");
                               return TupleOf(wind.local_ned_mps.value_or(wind.ned_mps));
                             })
      .def_property_readonly("wind_profile", [](const PracticeAircraft& self) { return *WindOf(self, "wind_profile").profile; })
      .def("set_wind", [](PracticeAircraft& self, const py::object& ned) { self.SetWind(WindFrom(ned)); }, py::arg("velocity"))
      .def(
          "change_wind",
          [](PracticeAircraft& self, const py::object& ned, const std::string& profile) { self.ChangeWind(WindFrom(ned), profile); },
          py::arg("base"), py::arg("profile"))
      .def("close", &PracticeAircraft::Close);

  // Each keeps the Python object of the runtime it flies.
  py::class_<VdtPractice, PracticeAircraft, std::shared_ptr<VdtPractice>>(module, "VdtPractice")
      .def(py::init<std::shared_ptr<aerodt::engine::runtime::FlownKp2>, double>(), py::arg("runtime"), py::arg("step_s"),
           py::keep_alive<1, 2>());
  py::class_<MultirotorPractice, PracticeAircraft, std::shared_ptr<MultirotorPractice>>(module, "MultirotorPractice")
      .def(py::init<std::shared_ptr<MultirotorPractice::Runtime>, double>(), py::arg("runtime"), py::arg("step_s"),
           py::keep_alive<1, 2>());
  py::class_<StickPractice, PracticeAircraft, std::shared_ptr<StickPractice>>(module, "StickPractice")
      .def(py::init([](std::shared_ptr<StickPractice::Cockpit> cockpit, std::shared_ptr<aerodt::models::FlightModel> model,
                       double step_s, const py::object& wind_ned_mps, const std::string& wind_profile, double climb_mps) {
             return std::make_shared<StickPractice>(std::move(cockpit), std::move(model), step_s, WindFrom(wind_ned_mps),
                                                    wind_profile, climb_mps);
           }),
           py::arg("cockpit"), py::arg("model"), py::arg("step_s"), py::arg("wind_ned_mps") = py::make_tuple(0.0, 0.0, 0.0),
           py::arg("wind_profile") = "steady", py::arg("climb_mps") = StickPractice::kBandClimbMps, py::keep_alive<1, 2>());
}
