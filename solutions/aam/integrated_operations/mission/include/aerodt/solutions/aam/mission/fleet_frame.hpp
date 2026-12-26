#pragma once

// The fleet of a scheduled day at one moment, finished. The thread that flies the day makes one, and the recorder, the live
// stream and the past of the risk calculation read the same one.

#include <array>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/live_entities.hpp"
#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::solutions::aam::mission {

// WGS-84 geodetic to earth-centred metres, the way the live wire of the day carries it. geodesy::ToEcef multiplies in another
// order, and its last bit differs now and then.
[[nodiscard]] foundation::geodesy::Ecef PlaceOnTheWire(double latitude_deg, double longitude_deg, double altitude_m);
// How an aircraft is moving, as earth-centred metres per second. `speed_mps` is the whole speed and `climb_mps` how much of it
// is upward; what is left goes along the heading. Nothing for an aircraft that stands or has no heading.
[[nodiscard]] std::optional<foundation::geodesy::Ecef> VelocityOnTheWire(double latitude_deg, double longitude_deg,
                                                                         std::optional<double> heading_deg, double speed_mps,
                                                                         double climb_mps);
// The aircraft as the twin shows it. An angle that is infinite has no sine: std::invalid_argument.
[[nodiscard]] engine::contracts::TwinEntity ToEntity(const engine::simulation::AircraftNow& aircraft, double epoch_s);

class FleetFrame final : public engine::contracts::LiveEntities {
 public:
  // `time_s`: seconds of the day, as the engine counts them. `epoch_s`: the same moment as UNIX time.
  FleetFrame(double time_s, double epoch_s, std::vector<engine::simulation::AircraftNow> aircraft);

  [[nodiscard]] double TimeS() const { return time_s_; }
  [[nodiscard]] double EpochS() const { return epoch_s_; }
  // Both in the order of the fleet.
  [[nodiscard]] const std::vector<engine::simulation::AircraftNow>& Aircraft() const { return aircraft_; }
  [[nodiscard]] std::span<const engine::contracts::TwinEntity> All() const override { return entities_; }
  // Written once, by the first who asks. An entity that is no JSON (a pitch that is no number) throws, to everybody who asks.
  [[nodiscard]] const std::string& Text() const override;

 private:
  double time_s_;
  double epoch_s_;
  std::vector<engine::simulation::AircraftNow> aircraft_;
  std::vector<engine::contracts::TwinEntity> entities_;
  mutable std::mutex writing_;  // for the two below
  mutable bool written_{false};
  mutable std::string text_;
};

}  // namespace aerodt::solutions::aam::mission
