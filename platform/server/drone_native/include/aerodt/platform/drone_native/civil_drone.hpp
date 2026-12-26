#pragma once

// A civil drone as the aircraft of a flight: the flight model of drone_runtime.hpp behind the seat every flight knows
// (engine/contracts/velocity_runtime.hpp), with what it reports to the screen and to the log.

#include <array>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/platform/drone_native/civil_instruments.hpp"
#include "aerodt/platform/drone_native/drone_runtime.hpp"

namespace aerodt::platform::drone_native {

class CivilDrone final : public engine::contracts::CameraDroneRuntime {
 public:
  // At rest on level ground.
  struct Start {
    double heading_deg{0.0};
    std::array<double, 3> home{37.5665, 126.9780, 38.0};  // latitude, longitude, height above the sea
    engine::contracts::WindVelocity wind_ned_mps{};
  };

  // Throws std::invalid_argument for a model, a place or a wind that cannot be.
  CivilDrone(std::string_view model, const Start& start);

  [[nodiscard]] engine::contracts::VelocityState Observe() override;
  engine::contracts::VelocityState Step(const engine::contracts::VelocityCommand& command, double elapsed_s) override;
  engine::contracts::VelocityState StepCameraImu(const engine::contracts::VelocityCommand& command, double elapsed_s,
                                                 std::vector<engine::contracts::CameraImuSample>& samples) override;
  void SetCruise(bool enabled) override;

  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return true; }
  void SetWind(const engine::contracts::WindVelocity& ned_mps) override;
  void Close() override;

  // What was compiled, to be compared with the catalogue.
  [[nodiscard]] AircraftIdentity Identify() const;

 private:
  // The flight model while the aircraft is open. The caller holds the lock.
  [[nodiscard]] DroneRuntime& Open() const;
  [[nodiscard]] engine::contracts::VelocityState Present() const;

  // One thread flies, another one may close.
  mutable std::mutex lock_;
  std::unique_ptr<DroneRuntime> drone_;
  std::shared_ptr<const std::vector<std::string>> surface_names_;
  engine::contracts::WindVelocity wind_ned_mps_{};
};

}  // namespace aerodt::platform::drone_native
