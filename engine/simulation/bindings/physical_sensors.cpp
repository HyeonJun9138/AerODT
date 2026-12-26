#include "aerodt/engine/simulation/physical_sensors.hpp"

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>

#include "aerodt/communication/python/python_object.hpp"
#include "sensor_packets.hpp"

namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;
using aerodt::communication::python::Member;
using aerodt::communication::python::MemberIf;
using aerodt::communication::python::TextIf;
using aerodt::communication::python::ToPython;

namespace {

// The numbers the sampler draws from, for the sender that delays and loses its packets with them.
struct RandomNumbers {
  aerodt::foundation::random::MersenneTwister* numbers;
};

class PhysicalSensors final : public aerodt::communication::python::HoldsPython {
 public:
  PhysicalSensors(py::dict model, std::int64_t seed, const models::KnownBias& known_bias)
      : model_(std::move(model)),
        known_bias_(known_bias),
        sensors_(simulation::PhysicalSensorModel::FromRecord(aerodt::communication::python::ToJson(model_)), known_bias, seed,
                 WantedProfile()) {}

  // The operator changes the profile in the model all samplers share, so it is looked up at every sample.
  py::list Sample(py::handle state, const py::object& elapsed, const py::object& utc, const py::object& phase) {
    if (const models::SensorProfile wanted = WantedProfile(); wanted != sensors_.Profile()) {
      sensors_.UseProfile(wanted);
      latest_.clear();
    }
    simulation::ObservedAircraft aircraft;
    simulation::ReadPlace(state, aircraft);
    simulation::ReadAttitude(state, aircraft);
    simulation::ReadVelocity(state, aircraft);
    py::list output;
    for (const auto& reading : sensors_.Sample(aircraft, elapsed.cast<double>(), utc.cast<double>(), std::nullopt)) {
      std::visit([&](const auto& measured) {
        using Reading = std::decay_t<decltype(measured)>;
        const py::object name = ToPython(std::string(Reading::kSensorId));
        py::dict item;
        item["sensor_id"] = name;
        item["sequence"] = measured.sequence;
        item["sample_time"] = utc;
        item["sample_monotonic_s"] = elapsed;
        item["frame"] = ToPython(std::string(Reading::kFrame));
        item["units"] = ToPython(std::string(Reading::kUnits));
        item["quality"] = "valid";
        if constexpr (std::is_same_v<Reading, contracts::VehicleReading>) {
          item["values"] = VehicleReport(state, phase);
          item["uncertainty"] = py::dict();
        } else {
          const auto [values, uncertainty] = simulation::MeasurementOf(measured);
          item["values"] = values;
          item["uncertainty"] = uncertainty;
        }
        item["nominal_hz"] = ToPython(measured.nominal_hz);
        if (measured.calibration_profile) item["calibration_profile"] = ToPython(*measured.calibration_profile);
        latest_[name] = item;
        output.append(item);
      }, reading);
    }
    return output;
  }

  [[nodiscard]] py::dict Sequence() const {
    const auto counted = sensors_.Counted();
    py::dict sequence;
    sequence["gnss"] = counted.gnss;
    sequence["ahrs"] = counted.ahrs;
    sequence["barometer"] = counted.barometer;
    sequence["imu"] = counted.imu;
    sequence["vehicle"] = counted.vehicle;
    return sequence;
  }

  [[nodiscard]] simulation::PhysicalSensors& Sensors() { return sensors_; }
  [[nodiscard]] const py::dict& Model() const { return model_; }
  // One dictionary from the first sample on; the items are the ones Sample() answered.
  [[nodiscard]] const py::dict& Latest() const { return latest_; }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(model_.ptr());
    Py_VISIT(latest_.ptr());
    return 0;
  }
  void ReleasePython() override { const py::object model = std::move(model_), latest = std::move(latest_); }

 private:
  // The aircraft's own report passes through as it is.
  [[nodiscard]] static py::dict VehicleReport(py::handle state, const py::object& phase) {
    py::dict values;
    values["flight_phase"] = phase;
    values["tilt_deg"] = Member<"tilt_deg">(state);
    values["rotor_radps"] = Member<"rotor_radps">(state);
    values["grounded"] = Member<"grounded">(state);
    values["route_target_index"] = Member<"route_target_index">(state);
    if (const py::handle actuators = MemberIf<"actuator_observation">(state); actuators && !actuators.is_none()) {
      values["actuator_observation"] = actuators;
    }
    return values;
  }

  [[nodiscard]] models::SensorProfile WantedProfile() const {
    const py::handle name = MemberIf<"sensor_profile">(model_);
    if (!name) return models::SensorProfile::kStochastic;
    return models::SensorProfileNamed(TextIf(name).value_or(""), known_bias_);
  }

  py::dict model_;
  models::KnownBias known_bias_;
  simulation::PhysicalSensors sensors_;
  py::dict latest_;
};

}  // namespace

AERODT_PYTHON_BINDING(physical_sensors, "sensor_calibration") {
  module.def("body_from_ned", [](const std::array<double, 3>& vector, double roll, double pitch, double yaw) {
    return ToPython(simulation::BodyFromNed(vector, roll, pitch, yaw));
  }, py::arg("vector"), py::arg("roll"), py::arg("pitch"), py::arg("yaw"));

  py::class_<RandomNumbers>(module, "RandomNumbers")
      .def("random", [](const RandomNumbers& self) { return self.numbers->Random(); })
      .def("gauss", [](const RandomNumbers& self, double mu, double sigma) { return self.numbers->Gauss(mu, sigma); },
           py::arg("mu") = 0.0, py::arg("sigma") = 1.0);

  py::class_<PhysicalSensors>(module, "PhysicalSensors", aerodt::communication::python::CollectsCycles<PhysicalSensors>())
      .def(py::init<py::dict, std::int64_t, const models::KnownBias&>(), py::arg("model"), py::arg("seed"),
           py::arg("known_bias"))
      .def("sample", &PhysicalSensors::Sample, py::arg("state"), py::arg("elapsed"), py::arg("utc"), py::arg("phase"))
      .def_property_readonly("model", &PhysicalSensors::Model)
      .def_property_readonly("latest", &PhysicalSensors::Latest)
      .def_property_readonly("sequence", &PhysicalSensors::Sequence)
      .def_property_readonly("random", py::cpp_function([](PhysicalSensors& self) {
        return RandomNumbers{&self.Sensors().Random()};
      }, py::keep_alive<0, 1>()))
      .def_property_readonly("gnss_bias", [](PhysicalSensors& self) { return self.Sensors().GnssBias(); })
      .def_property_readonly("baro_bias", [](PhysicalSensors& self) { return self.Sensors().BarometerBias(); })
      .def_property("gnss_outage_until", [](PhysicalSensors& self) { return self.Sensors().GnssOutageUntil(); },
                    [](PhysicalSensors& self, double elapsed) { self.Sensors().LoseGnssUntil(elapsed); });
}
