#pragma once

// A single connection's KP-2 six-DOF plant, driven from a fixed simulation clock.
//
// JSBSim integrates the airframe and the propellers. The motors, inverters and the battery, the control law, the wind and the
// effect of the ground on the rotors are calculated here, the law every 20 ms and the drives in every step of the plant.
// With the operator's own build of JSBSim (`kKfds`) the plant also integrates the electrics.
//
// A flight begins like this:
//   1. whoever has JSBSim loads the aircraft into a plant (vdt_kp2.py does)
//   2. SettleOnWheels puts it on the ground and says how it stands
//   3. a control law for that inertia, a battery and four drives
//   4. Kp2Runtime

#include <array>
#include <atomic>
#include <memory>
#include <string>
#include <variant>
#include <vector>

#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/engine/runtime/kp2_plant_port.hpp"
#include "aerodt/foundation/math/matrix3.hpp"

namespace aerodt::engine::runtime {

// The latitude of the VDT position sensor (geocentric) as the geodetic latitude the globe uses.
[[nodiscard]] double GeodeticLatitudeDeg(double geocentric_rad, double altitude_m);

struct Kp2Placement {
  double latitude_deg{};
  double longitude_deg{};
  double ground_elevation_m{};
  double heading_deg{};
  double clearance_m{};  // of the centre of gravity above the lowest wheel
  WindVelocity wind_mps{};
};

// The aircraft on its wheels after it has settled.
struct Kp2Stand {
  double latitude_deg{};
  double longitude_deg{};
  std::array<double, 2> metres_per_degree{};  // of latitude and longitude, here
  double datum_m{};                           // of the centre of gravity above the ground
  // Each contact's compression parked with the rotors still: what carrying its share of the weight is.
  std::array<double, kGearCount> gear_rest_m{};
  foundation::math::Matrix3 inertia_kgm2{};
};
// Throws std::runtime_error when the plant refuses the initial conditions.
[[nodiscard]] Kp2Stand SettleOnWheels(Kp2PlantPort& plant, const Kp2Placement& placement, double dt_s);

struct Kp2Power {
  std::variant<std::shared_ptr<simulation::Battery>, std::shared_ptr<simulation::OriginalBattery>> battery;
  std::array<std::shared_ptr<simulation::ElectricDrive>, control::kRotorCount> drives;
};

class Kp2Runtime : public FlownKp2 {
 public:
  // `setup.datum_m` is that of the stand. `ground_effect`: whether the ground lifts the rotors, if the aircraft has the
  // channels for it. The control law looks at the aircraft once before the flight begins.
  Kp2Runtime(Kp2FlightSetup setup, const Kp2Stand& stand, std::shared_ptr<Kp2PlantPort> plant,
             std::shared_ptr<control::Kp2Controller> controller, Kp2Power power, Kp2Wind wind, bool ground_effect);

  [[nodiscard]] std::shared_ptr<Kp2Observation> LookNative() override;
  [[nodiscard]] double BatteryCharge() const override;
  void ChargeOnDeck(double charge) override;
  [[nodiscard]] const std::vector<std::string>& Properties() const override { return properties_; }
  // The plant stays until the runtime goes: a step another thread has begun may still be at work in it.
  void Close() override { open_ = false; }

  [[nodiscard]] Kp2Measurement Feedback() const;

 protected:
  [[nodiscard]] bool IsOpen() const override { return open_; }
  void SetPlantWind(const WindVelocity& ned_mps) override;
  [[nodiscard]] double HeightAboveGroundM() const override;
  void Control(const control::Kp2Command& command) override;
  void StepPlant(int substep) override;
  [[nodiscard]] std::shared_ptr<void> Hold() const override;

 private:
  using Group = std::unique_ptr<Kp2PlantPort::Group>;
  // The names stand in runtime_vdt_kp2.cpp and runtime_vdt_kp2_observation.cpp, beside the code that takes the numbers.
  struct Channels {
    Group wind;
    Group measured;
    Group surfaces;
    Group blades;
    std::array<Group, control::kRotorCount> disks;
    Group load;
    Group actuators;
    Group observed;
  };
  class Rotors;

  [[nodiscard]] static Channels ChannelsOf(Kp2PlantPort& plant);
  [[nodiscard]] static std::vector<std::string> ObservedNames();
  // Holds only the incremental force for this control period, at the actual hub.
  void SetDiskForces(const control::Kp2Feedback& feedback);
  void ShareBudget();
  [[nodiscard]] double BusVoltageV() const;

  std::atomic<bool> open_{true};
  Kp2Stand stand_;
  std::shared_ptr<Kp2PlantPort> plant_;
  Channels channels_;
  Kp2Power power_;
  std::shared_ptr<const control::RotorAuthority> rotors_;
  std::vector<std::string> properties_;
  std::optional<double> cell_reserve_v_;
  bool ground_effect_{};
  control::RotorValues ground_force_n_{};
  control::RotorValues ground_gain_{1.0, 1.0, 1.0, 1.0};
};

}  // namespace aerodt::engine::runtime
