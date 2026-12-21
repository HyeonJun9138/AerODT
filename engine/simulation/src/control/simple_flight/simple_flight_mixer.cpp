#include "aerodt/digital_twin/simulation/control/simple_flight/simple_flight_mixer.hpp"
#include <stdexcept>
#include <type_traits>

namespace aerodt::digital_twin::simulation::control::simple_flight {
namespace {

std::variant<TiltrotorMixer, MultirotorMixer, WrenchMixer> MakeMixer(Airframe airframe,
    const MixerParameters& parameters, std::optional<WrenchMixerModel> geometry) {
  if (UsesWrenchAllocation(airframe)) {
    if (!geometry || geometry->airframe != airframe)
      throw std::invalid_argument("Wrench allocation requires geometry for the selected airframe.");
    geometry->limits = parameters;
    return WrenchMixer(std::move(*geometry));
  }
  if (geometry) throw std::invalid_argument("Geometry supplied to a legacy matrix mixer.");
  if (airframe == Airframe::vtol_quad_tiltrotor) return TiltrotorMixer(parameters);
  return MultirotorMixer(airframe, parameters);
}

}  // namespace

SimpleFlightMixer::SimpleFlightMixer(Airframe airframe, MixerParameters parameters,
                                   std::optional<WrenchMixerModel> geometry)
    : airframe_(airframe), mixer_(MakeMixer(airframe, parameters, std::move(geometry))) {}

std::vector<double> SimpleFlightMixer::Mix(const ControlAxes& controls) const {
  return std::visit([&controls](const auto& mixer) -> std::vector<double> {
    if constexpr (std::is_same_v<std::decay_t<decltype(mixer)>, WrenchMixer>)
      throw std::invalid_argument("Geometry mixer requires a wrench request and measured rotor directions.");
    else return mixer.Mix(controls);
  }, mixer_);
}

void SimpleFlightMixer::SetEnvironment(const aerodynamics::AerodynamicEnvironment& environment) {
  if (auto* mixer = std::get_if<WrenchMixer>(&mixer_)) mixer->SetEnvironment(environment);
}

const WrenchMixer& SimpleFlightMixer::Geometry() const {
  const auto* mixer = std::get_if<WrenchMixer>(&mixer_);
  if (!mixer) throw std::logic_error("This airframe uses a legacy matrix allocation.");
  return *mixer;
}
WrenchAllocation SimpleFlightMixer::AllocateWrench(const contracts::Wrench& request,
    const MixerFeedback& feedback, double tilt_command, bool rotor_cutoff) const {
  return Geometry().Allocate(request, feedback, tilt_command, rotor_cutoff);
}

}  // namespace aerodt::digital_twin::simulation::control::simple_flight
