#pragma once

// A civil runway aircraft as the aircraft of a flight: the flight model of conventional_runtime.hpp behind the seat of a stick
// (engine/contracts/velocity_runtime.hpp), with what it reports to the screen and to the log.

#include <array>
#include <memory>
#include <mutex>
#include <optional>
#include <string_view>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/platform/drone_conventional/conventional_runtime.hpp"
#include "aerodt/platform/drone_native/civil_instruments.hpp"

namespace aerodt::platform::drone_conventional {

class RunwayAircraft final : public engine::contracts::StickRuntime {
 public:
  // At rest at the start of a runway that runs along the heading.
  struct Start {
    double heading_deg{0.0};
    std::array<double, 3> home{};  // latitude, longitude, height above the sea
    engine::contracts::WindVelocity wind_ned_mps{};
    double runway_length_m{160.0};
    double runway_width_m{30.0};
  };

  // Throws std::invalid_argument for a model, a runway, a place or a wind that cannot be.
  RunwayAircraft(std::string_view model, const Start& start);

  [[nodiscard]] engine::contracts::StickState Observe() override;
  engine::contracts::StickState Step(const engine::contracts::StickCommand& command, double elapsed_s) override;

  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return true; }
  void SetWind(const engine::contracts::WindVelocity& ned_mps) override;
  void Close() override;

  // What was compiled, to be compared with the catalogue.
  [[nodiscard]] drone_native::AircraftIdentity Identify() const;

 private:
  // The flight model while the aircraft is open. The caller holds the lock.
  [[nodiscard]] ConventionalRuntime& Open() const;
  [[nodiscard]] engine::contracts::StickState Present() const;

  // One thread flies, another one may close.
  mutable std::mutex lock_;
  std::unique_ptr<ConventionalRuntime> plane_;
  engine::contracts::WindVelocity wind_ned_mps_{};
};

}  // namespace aerodt::platform::drone_conventional
