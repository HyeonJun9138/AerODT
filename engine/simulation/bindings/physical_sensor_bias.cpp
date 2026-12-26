#include "aerodt/engine/simulation/physical_sensor_bias.hpp"

#include <array>
#include <string>

#include "sensor_packets.hpp"

namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;

AERODT_PYTHON_BINDING(physical_sensor_bias, "sensor_calibration") {
  // Of the state only what the sensor measures is read. A sensor without a known error answers None.
  module.def("biased_measurement", [](const models::KnownBias& bias, const std::string& sensor, py::handle state,
                                      const std::array<double, 3>& force, const std::array<double, 3>& rates) -> py::object {
    simulation::ObservedAircraft aircraft;
    if (sensor == contracts::GnssReading::kSensorId) {
      simulation::ReadPlace(state, aircraft);
      simulation::ReadVelocity(state, aircraft);
      return py::cast(simulation::MeasurementOf(simulation::BiasedGnss(aircraft, bias)));
    }
    if (sensor == contracts::AhrsReading::kSensorId) {
      simulation::ReadAttitude(state, aircraft);
      return py::cast(simulation::MeasurementOf(simulation::BiasedAhrs(aircraft, bias)));
    }
    if (sensor == contracts::BarometerReading::kSensorId) {
      simulation::Read(simulation::Member<"altitude_m">(state), aircraft.altitude_m);
      return py::cast(simulation::MeasurementOf(simulation::BiasedBarometer(aircraft, bias)));
    }
    if (sensor == contracts::ImuReading::kSensorId) {
      return py::cast(simulation::MeasurementOf(simulation::ExactImu(force, rates, bias)));
    }
    return py::none();
  }, py::arg("known_bias"), py::arg("sensor"), py::arg("state"), py::arg("force"), py::arg("rates"));
}
