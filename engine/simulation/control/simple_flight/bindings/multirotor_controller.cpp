// The control law as Python uses it: with a law for the attitude of its own, from the dict of a feedback.
#include "aerodt/engine/control/multirotor_controller.hpp"

#include <algorithm>
#include <cstddef>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "aerodt/communication/python/record_view.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::engine::control;
using aerodt::engine::dynamics::multirotor::Airframe;
using aerodt::foundation::math::Matrix3;
using aerodt::foundation::math::Vector3;

namespace {

[[nodiscard]] py::tuple TupleOf(const Vector3& v) { return py::make_tuple(v.x, v.y, v.z); }

[[nodiscard]] Vector3 VectorFrom(py::handle given) {
  const Items parts(given);
  if (parts.Size() != 3) throw std::invalid_argument("three components are needed");
  return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
}

[[nodiscard]] AttitudeGains GainsFrom(py::handle given) {
  const Vector3 parts = VectorFrom(given);
  return {.attitude_radps = parts.x, .yaw_radps = parts.y, .damping = parts.z};
}

// A law written in Python: an object with `torque(errors, rate_goal, rates, gains)`, such as SimpleFlight's own library. It is
// built from the inertia alone and leads back to nothing that flies with it.
class PythonLaw final : public AttitudeLaw {
 public:
  explicit PythonLaw(py::object law) : law_(std::move(law)) {}

  [[nodiscard]] Vector3 Torque(const Vector3& errors_rad, const Vector3& rate_goal_radps, const Vector3& rates_radps,
                               const AttitudeGains& gains) const override {
    const py::gil_scoped_acquire lock;
    return VectorFrom(law_.Get().attr("torque")(TupleOf(errors_rad), TupleOf(rate_goal_radps), TupleOf(rates_radps),
                                          py::make_tuple(gains.attitude_radps, gains.yaw_radps, gains.damping)));
  }

 private:
  HeldObject law_;
};

[[nodiscard]] std::unique_ptr<const AttitudeLaw> LawFrom(const py::object& law) {
  if (law.is_none()) return nullptr;
  if (py::isinstance<RigidBodyAttitudeLaw>(law)) {
    return std::make_unique<RigidBodyAttitudeLaw>(law.cast<const RigidBodyAttitudeLaw&>());
  }
  return std::make_unique<PythonLaw>(law);
}

[[nodiscard]] py::array_t<bool> MaskOf(const std::vector<bool>& flags) {
  py::array_t<bool> mask(static_cast<py::ssize_t>(flags.size()));
  std::copy(flags.begin(), flags.end(), mask.mutable_data());
  return mask;
}

// A flag for each rotor (one alone speaks for all), or the numbers of the failed ones, counted from the end when negative.
[[nodiscard]] std::vector<bool> FailuresFrom(const py::object& failed, std::size_t rotor_count) {
  const py::array given(failed);
  if (given.size() > 0 && given.dtype().kind() == 'b') {
    const py::array_t<bool> flags(given);
    const auto size = static_cast<std::size_t>(flags.size());
    return size == 1 ? std::vector<bool>(rotor_count, *flags.data()) : std::vector<bool>(flags.data(), flags.data() + size);
  }
  std::vector<bool> mask(rotor_count, false);
  const auto count = static_cast<Py_ssize_t>(rotor_count);
  const Items numbers(failed);
  for (std::size_t i = 0; i < numbers.Size(); ++i) {
    const Py_ssize_t number = PyNumber_AsSsize_t(numbers[i].ptr(), PyExc_IndexError);
    if (number == -1 && PyErr_Occurred()) throw py::error_already_set();
    if (number < -count || number >= count) throw py::index_error("there is no rotor " + std::to_string(number));
    mask[static_cast<std::size_t>(number < 0 ? number + count : number)] = true;
  }
  return mask;
}

[[nodiscard]] NumberArray SampleUnder(MultirotorController& self, const py::dict& s, const NumberArray& command, double dt_s) {
  static const Key kAngles("angles"), kRates("rates"), kVelocity("velocity_ned"), kWind("wind_ned"), kDensity("rho");
  static const Key kAxial("rotor_axial_mps"), kEdge("rotor_edge_mps"), kSpeeds("rotor_speed_radps"), kBus("bus_v");
  const auto array = [&](const Key& name) { return NumberArray(Field(s, name)); };
  if (command.size() != 4) throw std::invalid_argument("a command is north, east, climb and turn");
  const NumberArray axial = array(kAxial), edge = array(kEdge);
  const py::object measured = FieldIf(s, kSpeeds);
  const NumberArray speeds = measured ? NumberArray(measured) : NumberArray(0);
  const double* const wanted = command.data();
  return NewArray(self.Update({.attitude_rad = VectorFrom(Field(s, kAngles)),
                               .rates_radps = VectorFrom(Field(s, kRates)),
                               .velocity_ned_mps = VectorFrom(Field(s, kVelocity)),
                               .wind_ned_mps = VectorFrom(Field(s, kWind)),
                               .density_kgm3 = Real(Field(s, kDensity)),
                               .rotor_axial_mps = Numbers(axial),
                               .rotor_edge_mps = Numbers(edge),
                               .rotor_speed_radps = Numbers(speeds),
                               .bus_v = Real(Field(s, kBus))},
                              {wanted[0], wanted[1], wanted[2], wanted[3]}, dt_s));
}

}  // namespace

AERODT_PYTHON_BINDING(multirotor_controller, "multirotor_airframe") {
  using py::arg;
  py::class_<RigidBodyAttitudeLaw>(module, "AttitudeLaw",
                                   "SimpleFlight's TrackAttitude: the arguments and the answer of `VdtSimpleFlight.torque`.")
      .def(py::init([](const py::object& inertia) {
             const std::vector<double> given = Reals(inertia);
             Matrix3 matrix;
             if (given.size() != matrix.values.size()) throw std::invalid_argument("관성 텐서는 9개 성분이어야 합니다.");
             std::copy(given.begin(), given.end(), matrix.values.begin());
             return RigidBodyAttitudeLaw(matrix);
           }),
           arg("inertia"))
      .def_property_readonly("inertia",
                             [](const RigidBodyAttitudeLaw& law) { return py::tuple(py::cast(law.Inertia().values)); })
      .def(
          "torque",
          [](const RigidBodyAttitudeLaw& law, const py::object& errors, const py::object& rate_goal, const py::object& rates,
             const py::object& gains) {
            return TupleOf(law.Torque(VectorFrom(errors), VectorFrom(rate_goal), VectorFrom(rates), GainsFrom(gains)));
          },
          arg("errors"), arg("rate_goal"), arg("rates"), arg("gains"));

  RecordClass<MultirotorGains>(module, "Gains")
      .Field("velocity_gain", &MultirotorGains::velocity_gain)
      .Field("vertical_gain", &MultirotorGains::vertical_gain)
      .Field("attitude_radps", &MultirotorGains::attitude_radps)
      .Field("yaw_radps", &MultirotorGains::yaw_radps)
      .Field("damping", &MultirotorGains::damping);
  RecordClass<MultirotorLimits>(module, "Limits")
      .Field("max_airspeed_mps", &MultirotorLimits::max_airspeed_mps)
      .Field("max_climb_mps", &MultirotorLimits::max_climb_mps)
      .Field("max_sink_mps", &MultirotorLimits::max_sink_mps)
      .Field("max_tilt_deg", &MultirotorLimits::max_tilt_deg)
      .Field("horizontal_accel_mps2", &MultirotorLimits::horizontal_accel_mps2)
      .Field("climb_accel_mps2", &MultirotorLimits::climb_accel_mps2)
      .Field("sink_accel_mps2", &MultirotorLimits::sink_accel_mps2)
      .Field("yaw_rate_deg_s", &MultirotorLimits::yaw_rate_deg_s)
      .Field("heading_lead_rad", &MultirotorLimits::heading_lead_rad);

  using Shared = std::shared_ptr<MultirotorController>;
  py::class_<MultirotorController, Shared>(module, "MultirotorController", R"(One aircraft's control law.

`update` takes the feedback and the velocity command each control step and returns the rotor speed commands (rad/s);
`targets` keeps the thrusts it allocated.)")
      .def(py::init([](std::shared_ptr<Airframe> airframe, const py::object& law, double heading_rad) {
             return std::make_shared<MultirotorController>(std::move(airframe), LawFrom(law), heading_rad);
           }),
           arg("airframe").none(false), arg("law") = py::none(), arg("heading_rad") = 0.0)
      .def("update", &SampleUnder, arg("s"), arg("command"), arg("dt"))
      .def(
          "set_failed_rotors",
          [](MultirotorController& self, const py::object& failed) {
            self.SetFailedRotors(FailuresFrom(failed, self.FailedRotors().size()));
          },
          arg("failed"), "The rotors the motor controllers report failed (indices or a mask); they are given no thrust.")
      .def("reset_heading", &MultirotorController::ResetHeading, arg("heading_rad"))
      .def_property_readonly("gains", [](const Shared& self) { return std::shared_ptr<MultirotorGains>(self, &self->gains); })
      .def_property_readonly("limits",
                             [](const Shared& self) { return std::shared_ptr<MultirotorLimits>(self, &self->limits); })
      .def_property_readonly("heading", &MultirotorController::Heading)
      .def_property_readonly("failed", [](const MultirotorController& self) { return Locked(MaskOf(self.FailedRotors())); })
      .def_property_readonly("targets", [](const MultirotorController& self) { return Locked(NewArray(self.Thrusts())); })
      .def_property_readonly("speeds", [](const MultirotorController& self) { return Locked(NewArray(self.Speeds())); })
      .def_property_readonly("diagnostics", [](const MultirotorController& self) {
        DictWriter record;
        if (self.Diagnostics()) self.Diagnostics()->WriteTo(record);
        return record.Record();
      });
}
