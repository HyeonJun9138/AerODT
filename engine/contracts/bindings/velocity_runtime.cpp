// The seats of a flown aircraft as Python types without a constructor: a flight that is handed an object of one of them flies
// it in C++, any other object is asked through Python (python_aircraft.hpp, and python_wind.hpp for the air it flies in).
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/contracts/wind_field.hpp"

#include <memory>

using namespace aerodt::engine::contracts;

AERODT_PYTHON_BINDING(velocity_runtime) {
  py::class_<WindField, std::shared_ptr<WindField>>(module, "WindField");
  py::class_<FlownAircraft, std::shared_ptr<FlownAircraft>>(module, "FlownAircraft");
  py::class_<VelocityRuntime, FlownAircraft, std::shared_ptr<VelocityRuntime>>(module, "VelocityRuntime");
  py::class_<CameraDroneRuntime, VelocityRuntime, std::shared_ptr<CameraDroneRuntime>>(module, "CameraDroneRuntime");
  py::class_<StickRuntime, FlownAircraft, std::shared_ptr<StickRuntime>>(module, "StickRuntime");
}
