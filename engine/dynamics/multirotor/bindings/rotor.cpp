// RotorSet and MotorSet over all rotors at once: arrays with one value for each rotor, or a plain number that holds for all.
#include "aerodt/engine/dynamics/multirotor/rotor.hpp"

#include <array>
#include <cstddef>
#include <stdexcept>
#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/number_arrays.hpp"

using aerodt::communication::python::NumberArray;
using aerodt::engine::dynamics::multirotor::MotorSet;
using aerodt::engine::dynamics::multirotor::RotorSet;

namespace {

// `formula(a, b, ...)` answers kAnswers numbers for one rotor; this asks it for every one of them. Plain numbers in, plain
// numbers out, as with any numpy formula.
template <std::size_t kAnswers, typename Formula, typename... Given>
[[nodiscard]] std::array<py::object, kAnswers> ForEachRotor(Formula formula, const Given&... given) {
  py::ssize_t count = 1;
  bool plain = true;
  const auto fit = [&](const NumberArray& values) {
    if (values.ndim() == 0) return;
    plain = false;
    if (values.ndim() > 1 || (values.size() != 1 && count != 1 && values.size() != count)) {
      throw std::invalid_argument("one value for each rotor is needed");
    }
    if (values.size() != 1) count = values.size();
  };
  (fit(given), ...);

  std::array<NumberArray, kAnswers> answers;
  std::array<double*, kAnswers> columns{};
  for (std::size_t k = 0; k < kAnswers; ++k) {
    answers[k] = NumberArray(count);
    columns[k] = answers[k].mutable_data();
  }
  const auto of_rotor = [](const NumberArray& values, py::ssize_t rotor) {
    return values.data()[values.size() == 1 ? 0 : rotor];
  };
  for (py::ssize_t rotor = 0; rotor < count; ++rotor) {
    const std::array<double, kAnswers> answer = formula(of_rotor(given, rotor)...);
    for (std::size_t k = 0; k < kAnswers; ++k) columns[k][rotor] = answer[k];
  }

  std::array<py::object, kAnswers> result;
  for (std::size_t k = 0; k < kAnswers; ++k) result[k] = plain ? py::object(py::float_(columns[k][0])) : py::object(answers[k]);
  return result;
}

}  // namespace

AERODT_PYTHON_BINDING(rotor) {
  using py::arg;

  py::class_<RotorSet>(
      module, "RotorSet",
      "Identical fixed-pitch rotors. All inputs and outputs are arrays over the rotors (or broadcast scalars).")
      .def(py::init([](double diameter_m, double solidity, double lift_slope_per_rad, double pitch_75_rad, double profile_drag,
                       double induced_factor, double descent_limit_mps) {
             return RotorSet({.diameter_m = diameter_m,
                              .solidity = solidity,
                              .lift_slope_per_rad = lift_slope_per_rad,
                              .pitch_75_rad = pitch_75_rad,
                              .profile_drag = profile_drag,
                              .induced_factor = induced_factor,
                              .descent_limit_mps = descent_limit_mps});
           }),
           py::kw_only(), arg("diameter_m"), arg("solidity"), arg("lift_slope_per_rad"), arg("pitch_75_rad"),
           arg("profile_drag"), arg("induced_factor"), arg("descent_limit_mps"))
      .def_property_readonly("radius", &RotorSet::Radius)
      .def_property_readonly("area", &RotorSet::Area)
      .def_property_readonly("s", &RotorSet::LiftFactor)
      .def_property_readonly("theta", &RotorSet::Pitch)
      .def_property_readonly("kappa", &RotorSet::InducedFactor)
      .def_property_readonly("profile", &RotorSet::ProfileFactor)
      .def_property_readonly("descent_limit", &RotorSet::DescentLimit)
      .def(
          "loads",
          [](const RotorSet& rotors, const NumberArray& omega, const NumberArray& v_axial, const NumberArray& v_edge,
             double rho) {
            const auto [thrust, torque, power, induced] = ForEachRotor<4>(
                [&](double speed, double axial, double edge) {
                  const auto load = rotors.Loads(speed, axial, edge, rho);
                  return std::array{load.thrust_n, load.torque_nm, load.power_w, load.induced_mps};
                },
                omega, v_axial, v_edge);
            return std::tuple(thrust, torque, power, induced);
          },
          arg("omega"), arg("v_axial"), arg("v_edge"), arg("rho"),
          "Thrust (N), shaft torque (N m), shaft power (W) and induced velocity (m/s) at rotor speeds `omega` (rad/s).")
      .def(
          "speed_for",
          [](const RotorSet& rotors, const NumberArray& thrust, const NumberArray& v_axial, const NumberArray& v_edge,
             double rho) {
            return ForEachRotor<1>(
                [&](double each, double axial, double edge) { return std::array{rotors.SpeedFor(each, axial, edge, rho)}; },
                thrust, v_axial, v_edge)[0];
          },
          arg("thrust"), arg("v_axial"), arg("v_edge"), arg("rho"),
          "The rotor speed (rad/s) that gives `thrust` (N) in this flow.");

  py::class_<MotorSet>(module, "MotorSet",
                       "Direct-drive motors with their controllers, holding each rotor at a commanded speed.")
      .def(
          py::init([](double rotor_inertia_kgm2, double time_constant_s, double torque_constant_nm_per_a, double resistance_ohm,
                      double peak_torque_nm, double modulation, double drag_nm_per_radps, double controller_efficiency) {
            return MotorSet{.rotor_inertia_kgm2 = rotor_inertia_kgm2,
                            .time_constant_s = time_constant_s,
                            .torque_constant_nm_per_a = torque_constant_nm_per_a,
                            .resistance_ohm = resistance_ohm,
                            .peak_torque_nm = peak_torque_nm,
                            .modulation = modulation,
                            .drag_nm_per_radps = drag_nm_per_radps,
                            .controller_efficiency = controller_efficiency};
          }),
          py::kw_only(), arg("rotor_inertia_kgm2"), arg("time_constant_s"), arg("torque_constant_nm_per_a"),
          arg("resistance_ohm"), arg("peak_torque_nm"), arg("modulation"), arg("drag_nm_per_radps"),
          arg("controller_efficiency"))
      .def_readonly("inertia", &MotorSet::rotor_inertia_kgm2)
      .def_readonly("tau", &MotorSet::time_constant_s)
      .def_readonly("kt", &MotorSet::torque_constant_nm_per_a)
      .def_readonly("resistance", &MotorSet::resistance_ohm)
      .def_readonly("peak", &MotorSet::peak_torque_nm)
      .def_readonly("modulation", &MotorSet::modulation)
      .def_readonly("drag", &MotorSet::drag_nm_per_radps)
      .def_readonly("controller_efficiency", &MotorSet::controller_efficiency)
      .def(
          "available",
          [](const MotorSet& motors, const NumberArray& omega, double bus_v) {
            return ForEachRotor<1>([&](double speed) { return std::array{motors.Available(speed, bus_v)}; }, omega)[0];
          },
          arg("omega"), arg("bus_v"), "The most torque each motor can give at its speed and the bus voltage.")
      .def("top_speed", &MotorSet::TopSpeed, arg("bus_v"), arg("aero_coefficient"),
           R"(The highest steady speed: where the aerodynamic torque (`aero_coefficient` * omega^2 in still air) and
the motor's own drag meet the motor's torque (current limit or bus voltage, whichever binds).)")
      .def(
          "torque",
          [](const MotorSet& motors, const NumberArray& omega, const NumberArray& target, const NumberArray& aero_torque,
             double bus_v, const NumberArray& powered) {
            return ForEachRotor<1>([&](double speed, double wanted, double aero,
                                       double on) { return std::array{motors.Torque(speed, wanted, aero, bus_v, on != 0.0)}; },
                                   omega, target, aero_torque, powered)[0];
          },
          arg("omega"), arg("target"), arg("aero_torque"), arg("bus_v"), arg("powered"),
          "Motor torque for each rotor: the speed loop's demand within what the motor can give, none if unpowered.")
      .def(
          "bus_power",
          [](const MotorSet& motors, const NumberArray& omega, const NumberArray& torque) {
            return ForEachRotor<1>([&](double speed, double each) { return std::array{motors.BusPower(speed, each)}; }, omega,
                                   torque)[0];
          },
          arg("omega"), arg("torque"),
          "Electrical power each motor draws from the bus (W): shaft power, copper loss, controller loss.");
}
