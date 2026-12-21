#pragma once

#include <span>
#include <string>
#include <vector>

#include "aerodt/digital_twin/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/digital_twin/simulation/actuation/tilt_actuator.hpp"
#include "aerodt/digital_twin/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/digital_twin/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/tiltrotor_mixer.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/airframe.hpp"

namespace aerodt::digital_twin::simulation::control::simple_flight {

struct MixerRotor {
  std::string id;
  std::size_t command_index{};
  actuation::RotorParameters parameters;
};
struct MixerTilt {
  std::string id;
  std::size_t command_index{};
  std::size_t rotor_index{};
  actuation::TiltParameters parameters;
};
struct MixerSurface {
  std::string id;
  std::size_t command_index{};
  actuation::ControlSurfaceParameters actuator;
  aerodynamics::LiftingSurface surface;
};
struct WrenchMixerModel {
  MixerParameters limits;
  std::vector<MixerRotor> rotors;
  std::vector<MixerTilt> tilts;
  std::vector<MixerSurface> surfaces;
  std::vector<aerodynamics::DragFace> drag_faces;
  aerodynamics::AerodynamicEnvironment environment;
  double force_scale_n{1.0};
  double moment_scale_nm{1.0};
  double moment_priority{1.0};
  double vertical_priority{1.0};
  Airframe airframe{Airframe::vtol_front_tiltrotor};
};
// A transient view of the current actuator state; the runtime retains ownership.
struct MixerFeedback {
  foundation::math::Quaternion body_to_ned;
  foundation::math::Vector3 velocity_ned_mps;
  std::vector<foundation::math::Quaternion> rotor_rotations;
  std::vector<double> surface_angles_rad;
};
struct WrenchAllocation {
  std::vector<double> commands;
  contracts::Wrench requested;
  contracts::Wrench predicted;
  contracts::Wrench residual;
  std::vector<bool> lower_saturated;
  std::vector<bool> upper_saturated;
  bool solver_converged{};
};

// Bounded allocation, housed exclusively in the SimpleFlight mixer family.
class WrenchMixer final {
 public:
  explicit WrenchMixer(WrenchMixerModel model);
  // One trim search varies attitude while rotor geometry, air density and
  // the requested wrench stay fixed. The mixer must outlive the search.
  class TrimSweep final {
   public:
    TrimSweep(const WrenchMixer& mixer, const contracts::Wrench& request, const MixerFeedback& measured);
    void At(const foundation::math::Quaternion& attitude, WrenchAllocation& result);
   private:
    const WrenchMixer& mixer_;
    const contracts::Wrench request_;
    const aerodynamics::AerodynamicEnvironment environment_;
    MixerFeedback feedback_;
    std::vector<actuation::RotorOutput> full_power_;
  };
  void SetEnvironment(const aerodynamics::AerodynamicEnvironment& environment) {
    environment.Validate();
    model_.environment = environment;
  }
  [[nodiscard]] WrenchAllocation Allocate(const contracts::Wrench& requested,
      const MixerFeedback& feedback, double tilt_command, bool rotor_cutoff = false) const;
  [[nodiscard]] contracts::Wrench Predict(const std::vector<double>& commands,
      const MixerFeedback& feedback) const;
  [[nodiscard]] const WrenchMixerModel& Model() const noexcept { return model_; }
 private:
  void AllocateInto(const contracts::Wrench& requested, const MixerFeedback& feedback,
                    double tilt, bool rotor_cutoff, const aerodynamics::AerodynamicEnvironment& environment,
                    std::span<const actuation::RotorOutput> full_power, WrenchAllocation& out) const;
  WrenchMixerModel model_;
  std::vector<actuation::RotorActuator> rotors_;
};

}  // namespace aerodt::digital_twin::simulation::control::simple_flight
