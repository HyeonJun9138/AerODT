#include <array>
#include <chrono>
#include <cmath>
#include <iostream>
#include <stdexcept>

#include "aerodt/engine/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/actuation/tilt_actuator.hpp"

namespace {

using namespace aerodt::engine::simulation::actuation;
using aerodt::foundation::math::Quaternion;
using aerodt::foundation::math::SameBits;
using aerodt::foundation::math::Vector3;

void Near(double actual, double expected, double tolerance, const char* label) {
  if (!std::isfinite(actual) || std::abs(actual - expected) > tolerance) {
    std::cerr << label << ": expected " << expected << ", got " << actual << '\n';
    throw std::runtime_error("Actuator parity assertion failed.");
  }
}

RotorParameters UamRotor(RotorTurningDirection direction) {
  return {
      .position_body_m = {3.2, -3.2, -0.01},
      .normal_rotor = {0.0, 0.0, -1.0},
      .turning_direction = direction,
      .coefficient_of_thrust = 0.109919,
      .coefficient_of_torque = 0.040164,
      .max_rpm = 6396.667,
      .propeller_diameter_m = 0.6,
      .smoothing_time_constant_s = 0.005,
  };
}

void TestUamRotorConstantsAndFilter() {
  RotorActuator rotor(UamRotor(RotorTurningDirection::clockwise));
  Near(rotor.MaxThrustN(), 198.34389772549753, 1e-9, "maximum thrust");
  Near(rotor.MaxTorqueNm(), 6.920769980073825, 1e-9, "maximum torque");

  const auto output = rotor.Update(0.25, std::chrono::milliseconds(3));
  const double filtered = 0.25 * (1.0 - std::exp(-0.003 / 0.005));
  Near(output.filtered_control, filtered, 1e-12, "filtered rotor control");
  Near(output.thrust_n, filtered * rotor.MaxThrustN(), 1e-9, "filtered thrust");
  if (!(output.reaction_torque_nm > 0.0)) {
    throw std::runtime_error("Clockwise rotor torque sign changed.");
  }
}

void TestRotorTelemetryMatchesAppliedLoads() {
  const auto rotation = Quaternion::FromAxisAngle({0., -1., 0.}, .74);
  for (const auto turn : {RotorTurningDirection::clockwise, RotorTurningDirection::counter_clockwise}) {
    for (const double ratio : {0., .72, 1., 1.13}) {
      RotorActuator rotor(UamRotor(turn));
      rotor.SetTilt(rotation);
      rotor.SetAirDensityRatio(ratio);
      const auto actual = rotor.Update(.65, std::chrono::milliseconds(4));
      const auto steady = rotor.PredictSteadyOutput(actual.filtered_control, rotation, ratio);
      for (const auto& r : {actual, steady}) {
        Near(r.thrust_n, rotor.MaxThrustN() * actual.filtered_control * ratio, 1e-10, "thrust at local density");
        Near(r.thrust_n, r.force_body_n.Norm(), 1e-10, "thrust along tilted axis");
        Near(r.reaction_torque_nm, static_cast<int>(turn) * r.torque_body_nm.Norm(), 1e-10, "shaft torque");
        Near(r.rotating_speed_radps, actual.rotating_speed_radps, 1e-10, "steady shaft speed");
        Near(r.power_w, std::abs(r.reaction_torque_nm) * actual.rotating_speed_radps, 1e-9, "shaft power");
      }
      rotor.SetFaulted(true);
      const auto failed = rotor.Update(.8, std::chrono::milliseconds(4));
      Near(failed.thrust_n + failed.rotating_speed_radps + failed.power_w, 0., 0., "failed rotor");
    }
  }
}

void Same(const Vector3& actual, const Vector3& expected, const char* label) {
  if (!SameBits(actual.x, expected.x) || !SameBits(actual.y, expected.y) || !SameBits(actual.z, expected.z)) {
    std::cerr << label << " differs\n";
    throw std::runtime_error("Actuator parity assertion failed.");
  }
}

// Actuators keep the exponential of a step, and the answer and the rotation of a nacelle at rest. Every tick has
// to give the bits of the plain formulas, at both ends of the travel and down to the smallest angle there is.
void TestWhatActuatorsKeepDoesNotShow() {
  constexpr std::chrono::milliseconds step(4);
  const TiltParameters free{.angle_max_rad = 1.57, .smoothing_time_constant_s = .15, .axis = {0., -1., 0.}};
  auto limits = free;
  limits.maximum_rate_radps = .2;
  limits.maximum_acceleration_radps2 = .5;
  auto parameters = UamRotor(RotorTurningDirection::clockwise);
  parameters.tilt_hinge_body_m = Vector3{3., -3.2, .1};
  TiltActuator tilt(free), limited(limits);
  RotorActuator rotor(parameters);
  const double kept = std::exp(-.004 / .15);
  double control = 0.;
  TiltOutput before{};
  int resting = 0;
  for (int tick = 0; tick < 70000; ++tick) {
    const double command = tick < 30000 ? 1. : 0.;
    control = control * kept + command * (1. - kept);
    const auto rotation = Quaternion::FromAxisAngle(free.axis, 1.57 * control);
    const auto tilted = tilt.Update(command, step);
    Same({tilted.angle_rad, tilted.rotation.w, tilted.rotation.y}, {1.57 * control, rotation.w, rotation.y}, "nacelle");
    rotor.SetTilt(tilted.rotation);
    const auto running = rotor.Update(.5, step);
    const auto steady = rotor.PredictSteadyOutput(running.filtered_control, rotation.Normalized(), 1.);
    Same(running.position_body_m, steady.position_body_m, "hub");
    Same(running.force_body_n, steady.force_body_n, "force");
    Same(running.torque_body_nm, steady.torque_body_nm, "torque");
    // One with limits holds its rate as well. Standing still, a fresh one at the same place has the same state.
    const auto now = limited.Update(command, step);
    if (tick > 0 && before.rate_radps == 0.) {
      TiltActuator fresh(limits);
      fresh.Reset(before.filtered_control);
      const auto expected = fresh.Update(command, step);
      Same({now.angle_rad, now.rate_radps, now.rotation.y}, {expected.angle_rad, expected.rate_radps, expected.rotation.y}, "limited nacelle");
      ++resting;
    }
    before = now;
  }
  if (resting < 20000 || !(control > 0. && control < 1e-300)) throw std::runtime_error("The nacelle did not come to rest.");
}

// The length of an endless rotation is no number, and what is left of it has none. Setting it is no fault; every update
// refuses it as long as it stands.
void TestEndlessRotationIsRefusedByUpdates() {
  RotorActuator rotor(UamRotor(RotorTurningDirection::clockwise));
  const auto refusals = [&] {
    int found = 0;
    for (int tick = 0; tick < 2; ++tick) try {
      (void)rotor.Update(.5, std::chrono::milliseconds(4));
    } catch (const std::invalid_argument&) {
      ++found;
    }
    return found;
  };
  const int before = refusals();
  rotor.SetTilt({1e200, 0., 1e200, 0.});
  const int during = refusals();
  rotor.SetTilt(Quaternion::FromAxisAngle({0., -1., 0.}, .5));
  if (before != 0 || during != 2 || refusals() != 0) throw std::runtime_error("An endless rotation has to be refused by the updates.");
}

void TestTiltRotatesRotorWrench() {
  TiltActuator tilt({
      .angle_min_rad = 0.0,
      .angle_max_rad = 1.57,
      .smoothing_time_constant_s = 0.5,
      .axis = {0.0, -1.0, 0.0},
  });
  const auto tilt_output = tilt.Update(1.0, std::chrono::milliseconds(100));
  Near(tilt_output.filtered_control, 1.0 - std::exp(-0.2), 1e-12, "tilt filter");

  RotorActuator rotor(UamRotor(RotorTurningDirection::counter_clockwise));
  rotor.SetTilt(Quaternion::FromAxisAngle({0.0, -1.0, 0.0}, 3.14159265358979323846 / 2.0));
  const auto output = rotor.Update(1.0, std::chrono::seconds(1));
  Near(output.force_body_n.x, output.thrust_n, 1e-9, "forward tilted thrust");
  Near(output.force_body_n.z, 0.0, 1e-9, "vertical tilted thrust");
  if (!(output.reaction_torque_nm < 0.0)) {
    throw std::runtime_error("Counter-clockwise rotor torque sign changed.");
  }
}

void TestTiltTravelAndReversal() {
  using namespace std::chrono;
  // The aft Joby pair has mirrored hinges. Accelerate, reverse under load,
  // reach both stops and hold a partial angle without chatter.
  for (int ms : {4, 6, 20}) {
    const double dt = ms / 1000.;
    for (double sign : {1., -1.}) {
      TiltActuator hinge({.angle_max_rad = 1.5, .smoothing_time_constant_s = .09,
                          .maximum_rate_radps = .6, .angle_sign = sign,
                          .maximum_acceleration_radps2 = 1.5});
      double previous = 0., rate = 0.;
      auto move = [&](double command, int n) {
        for (int i = 0; i < n; ++i) {
          const auto out = hinge.Update(command, milliseconds(ms));
          const double angle = sign * out.angle_rad;
          const double next = (angle - previous) / dt;
          Near(out.rate_radps, sign * next, 1e-10, "measured hinge speed with local shaft sign");
          if (!(angle >= 0. && angle <= 1.5 && std::abs(next) <= .6 + 1e-10 &&
                std::abs(next - rate) <= 1.5 * dt + 1e-10)) {
            throw std::runtime_error("Tilt travel, velocity or acceleration exceeded");
          }
          previous = angle;
          rate = next;
        }
      };
      move(1., 600 / ms);
      Near(rate, .6, 1e-9, "nacelle reaches rated speed");
      move(-1., 1);
      Near(rate, .6 - 1.5 * dt, 1e-9, "reversal brakes before changing direction");
      move(0., 4000 / ms);
      Near(previous, 0., 1e-9, "vertical stop");
      move(1.1, 6000 / ms);
      Near(previous, 1.5, 1e-9, "forward stop");
      move(.397, 5000 / ms);
      Near(previous, .397 * 1.5, 1e-9, "partial tilt hold");
      move(1., 500 / ms);
      hinge.Reset(.25);
      const auto out = hinge.Update(0., milliseconds(ms));
      Near(sign * out.angle_rad, .375 - 1.5 * dt * dt, 1e-10, "reset clears rate");
    }
  }
  for (double bad : {0., -1., std::numeric_limits<double>::quiet_NaN()}) {
    try {
      TiltActuator invalid({.maximum_acceleration_radps2 = bad});
      throw std::runtime_error("Invalid tilt acceleration accepted");
    } catch (const std::invalid_argument&) {}
  }
}

void TestRotorWrenchAggregation() {
  std::array<RotorOutput, 2> outputs{};
  outputs[0].position_body_m = {1.0, 0.0, 0.0};
  outputs[0].force_body_n = {0.0, 0.0, -10.0};
  outputs[1].position_body_m = {-1.0, 0.0, 0.0};
  outputs[1].force_body_n = {0.0, 0.0, -10.0};
  const auto wrench = AggregateRotorWrench(outputs.data(), outputs.size(), Quaternion{});
  Near(wrench.force_ned_n.z, -20.0, 1e-12, "aggregate force");
  Near(wrench.torque_body_nm.y, 0.0, 1e-12, "balanced pitch torque");
}

void TestOffsetHingeRotatesTheThrustApplicationPoint() {
  using aerodt::foundation::math::Vector3;
  auto parameters = UamRotor(RotorTurningDirection::clockwise);
  parameters.position_body_m = {.54, -.53, -.45};
  parameters.tilt_hinge_body_m = Vector3{.52, -.53, -.38};
  RotorActuator rotor(parameters);
  const auto tilt = Quaternion::FromAxisAngle({0, -1, 0}, std::acos(-1.0) / 2);
  rotor.SetTilt(tilt);
  auto output = rotor.Update(1.0, std::chrono::seconds(1));
  Near(output.position_body_m.x, .59, 1e-12, "offset hub advances at forward tilt");
  Near(output.position_body_m.z, -.36, 1e-12, "offset hub drops at forward tilt");
  const auto predicted = rotor.PredictSteadyOutput(1, tilt, 1);
  Near(predicted.position_body_m.z, output.position_body_m.z, 1e-12, "mixer and physics use the same hub");
  const auto wrench = AggregateRotorWrench(&output, 1, Quaternion{});
  Near(wrench.torque_body_nm.y, -.36 * output.thrust_n, 1e-8, "correct forward thrust pitch moment");
}

void TestControlSurfaceFilterAndAngle() {
  ControlSurfaceActuator surface({
      .rotation_rate_rad_per_unit = 0.524,
      .smoothing_time_constant_s = 0.005,
  });
  const auto output = surface.Update(0.5, std::chrono::milliseconds(3));
  const double filtered = 0.5 * (1.0 - std::exp(-0.003 / 0.005));
  Near(output.filtered_control, filtered, 1e-12, "filtered control-surface command");
  Near(output.angle_rad, 0.524 * filtered, 1e-12, "control-surface angle");
}

}  // namespace

int main() {
  TestUamRotorConstantsAndFilter();
  TestWhatActuatorsKeepDoesNotShow();
  TestEndlessRotationIsRefusedByUpdates();
  TestRotorTelemetryMatchesAppliedLoads();
  TestTiltRotatesRotorWrench();
  TestTiltTravelAndReversal();
  TestRotorWrenchAggregation();
  TestOffsetHingeRotatesTheThrustApplicationPoint();
  TestControlSurfaceFilterAndAngle();
  std::cout << "AERODT_ACTUATOR_PARITY=PASS\n";
  return 0;
}
