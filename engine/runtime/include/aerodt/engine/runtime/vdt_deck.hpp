#pragma once

// Kinematic ground handling for a pilot's KP-2 flight, in the flight's own north/east frame.
//
// The pilot steers on the deck; the plant still owns gear, power, wind and the clock. At liftoff the solver keeps its
// settled state: from then on one turn and one shift carry positions, velocities, headings and wind between the solver's
// axes ("native") and those of the site.

#include <array>
#include <cstddef>
#include <optional>
#include <vector>

namespace aerodt::engine::runtime {

// A horizontal vector: a place (m), a velocity or the wind (m/s).
struct LevelVector {
  double north{};
  double east{};
};

// Where the aircraft stands on the deck and where its nose points.
struct DeckStand {
  LevelVector place_m;
  double heading_deg{};
};

struct LevelMotion {
  LevelVector place_m;
  LevelVector velocity_mps;
  double heading_deg{};
};

// The way to the next corner of the taxiway and whether the aircraft may stop there for good.
struct DeckGuidance {
  LevelVector next_corner_m;
  double bearing_deg{};
  double next_m{};
  double remaining_m{};  // straight to the end of the taxiway
  double speed_mps{};
  bool blocked{};
  double dock_radius_m{};
  bool can_dock{};
};

// What of a plant's observation depends on the axes it is given in.
struct LocatedObservation {
  LevelMotion motion;
  std::array<double, 3> gps_velocity_ned_mps{};
  double gps_latitude_deg{};
  double gps_longitude_deg{};
  double compass_deg{};
  double heading_reference_deg{};  // of the controller
  double yaw_rate_deg_s{};
  double gyro_yaw_radps{};
  LevelVector wind_mps;  // where it blows to
  double wind_speed_mps{};
  double wind_from_deg{};
};

class DeckFrame {
 public:
  // `metres_per_degree` of latitude and longitude, for the GPS.
  DeckFrame(const DeckStand& stand, const std::array<double, 2>& metres_per_degree)
      : stand_(stand), metres_per_degree_(metres_per_degree) {}

  // Puts the aircraft at the start of a taxiway, for the pilot to drive it to the end. Throws std::invalid_argument for a
  // line of fewer than two points.
  void Drive(std::vector<LevelVector> line, double heading_deg, double speed_limit_mps, double dock_radius_m = 2.0);
  // `drive` and `steer` are the pilot's sticks, -1 to 1. Leaving the taxiway by more than 3 m is refused.
  void Advance(double dt_s, double drive, double steer);
  [[nodiscard]] DeckGuidance Guidance() const;
  // Ends the drive. Throws std::invalid_argument while the aircraft moves, turns or is not yet there.
  void Park();
  // Liftoff: the solver's state becomes the pose on the deck, and moves on by itself from there.
  void Release(const LevelMotion& native);

  [[nodiscard]] LevelVector ToNative(const LevelVector& site) const;
  [[nodiscard]] LevelVector ToSite(const LevelVector& native) const;
  // The aircraft in the axes of the site. While it stands on the deck the solver's motion does not count.
  [[nodiscard]] LevelMotion Pose(const LevelMotion& native) const;
  // A fresh observation of the solver, carried over into the axes of the site.
  void Locate(LocatedObservation& observation) const;

  // Nothing once released.
  [[nodiscard]] const std::optional<DeckStand>& Stand() const { return stand_; }
  void SetStand(const std::optional<DeckStand>& stand) { stand_ = stand; }
  [[nodiscard]] bool Driving() const { return driving_; }
  [[nodiscard]] double SpeedMps() const { return speed_mps_; }
  void SetSpeedMps(double speed_mps) { speed_mps_ = speed_mps; }
  [[nodiscard]] double TravelM() const { return travel_m_; }
  [[nodiscard]] double SpeedLimitMps() const { return speed_limit_mps_; }
  [[nodiscard]] const std::vector<LevelVector>& Line() const { return line_; }
  [[nodiscard]] bool Blocked() const { return blocked_; }  // the last step would have left the taxiway
  [[nodiscard]] bool Turning() const { return turning_; }
  // From the solver's axes to the site's: first the turn, then the shift.
  [[nodiscard]] double TurnDeg() const { return turn_deg_; }
  [[nodiscard]] LevelVector OffsetM() const { return offset_m_; }
  void SetOffsetM(const LevelVector& offset_m) { offset_m_ = offset_m; }

 private:
  struct Nearest {
    double distance_m{};
    std::size_t next_corner{};  // the end of the nearest leg; the later one of two equally near
  };
  // The distance to the connected taxiway, including the round ends of each leg.
  [[nodiscard]] Nearest NearestLeg(const LevelVector& place_m) const;

  std::optional<DeckStand> stand_;
  std::array<double, 2> metres_per_degree_;
  double turn_deg_{0.0};
  double cosine_{1.0};
  double sine_{0.0};
  LevelVector offset_m_;

  std::vector<LevelVector> line_;
  double speed_limit_mps_{};
  double dock_radius_m_{};
  bool driving_{false};
  double speed_mps_{};
  double yaw_rate_deg_s_{};
  double travel_m_{};
  bool blocked_{false};
  bool turning_{false};
};

}  // namespace aerodt::engine::runtime
