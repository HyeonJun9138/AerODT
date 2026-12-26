#include "aerodt/engine/dynamics/vdt/vdt_flight_dynamics.hpp"

#include <array>
#include <cmath>
#include <stdexcept>

namespace aerodt::engine::dynamics::vdt {
namespace {

constexpr std::array<std::string_view, kRotorActuators> kThrottles{"throttle1", "throttle2", "throttle3", "throttle4"};

[[nodiscard]] Airframe AirframeOf(const std::shared_ptr<const AircraftDatabase>& aircraft,
                                  std::shared_ptr<const Aerodynamics> aerodynamics) {
  if (!aircraft) throw std::invalid_argument("flight dynamics without an aircraft");
  return {.mass = aircraft->mass, .wheels = aircraft->wheels, .aerodynamics = std::move(aerodynamics)};
}

}  // namespace

std::string ActuatorNumber(std::string_view rotor_id) {
  constexpr std::string_view kRotor = "rotor";
  std::string number(rotor_id);
  for (std::size_t at = 0; (at = number.find(kRotor, at)) != std::string::npos;) number.erase(at, kRotor.size());
  return number;
}

std::optional<double> BladePitchFor(std::string_view rotor_id, const ActuatorCommands& commands) {
  const auto usable = [](const std::optional<double>& pitch_deg) { return pitch_deg && std::isfinite(*pitch_deg); };
  const std::string number = ActuatorNumber(rotor_id);
  for (std::size_t i = 0; i < kRotorActuators; ++i) {
    if (number == std::to_string(i + 1) && usable(commands.blade_pitch_deg[i])) return commands.blade_pitch_deg[i];
  }
  return usable(commands.shared_blade_pitch_deg) ? commands.shared_blade_pitch_deg : std::nullopt;
}

RotorCommand CommandFor(const RotorInstallation& rotor, const ActuatorCommands& commands, double inflow_mps) {
  RotorCommand command{
      .throttle = 0.0, .inflow_mps = inflow_mps, .pitch_deg = {}, .blade_pitch_deg = BladePitchFor(rotor.id, commands)};
  for (std::size_t i = 0; i < kRotorActuators; ++i) {
    if (rotor.throttle_actuator == kThrottles[i]) command.throttle = commands.throttle[i];
  }
  if (rotor.tiltable && rotor.tilt_actuator != "none") {
    command.pitch_deg = rotor.tilt_actuator == "tilt_L"   ? commands.tilt_deg.left
                        : rotor.tilt_actuator == "tilt_R" ? commands.tilt_deg.right
                                                          : rotor.hover_pitch_deg;
  }
  return command;
}

FlightDynamics::FlightDynamics(std::shared_ptr<const AircraftDatabase> aircraft,
                               std::shared_ptr<const Aerodynamics> aerodynamics, double step_s, const FlightStart& start)
    : body_(AirframeOf(aircraft, std::move(aerodynamics)), step_s, start),
      propulsion_(aircraft, step_s),
      commands_(aircraft->rotors.size()) {}

void FlightDynamics::Initialize(const FlightStart& start, std::span<const ChannelStart> rotors) {
  body_.Initialize(start);
  propulsion_.SetTimeStep(body_.StepSeconds());
  propulsion_.Initialize(rotors);
}

void FlightDynamics::Step(int electrical_steps) {
  Step(
      electrical_steps, [](const PropulsionConditions&, std::span<RotorCommand>) {},
      [](const PropulsionConditions&, std::span<const RotorCommand>, BodyLoads&) {});
}

}  // namespace aerodt::engine::dynamics::vdt
