#pragma once

// How far each KP-2 travels from a ground speed to a stop in each return method, as measured.
//
// The flight test braked at a distance worked out from a constant deceleration (the
// controller's braking limit scaled down, 0.94 m/s^2 for the KP-2A). Once the nacelles are
// upright the full-size aircraft still flies on its wing above about 45 m/s and slows by its
// drag alone, near 0.64 m/s^2, so it braked late and stopped 250 m past the Yongsan pad before
// turning back to it; the small one's slower return methods overran by 100 to 370 m.
//
// These tables are the distance and time to a stop from each speed, read off a reconversion
// flown from cruise with the zero-velocity command it has always used
// (tools/calibrate_vehicle_twin_braking.py). A flight starts braking where its table says it
// stops a little short (kStopShare), then is told on the way how fast it may still go for the
// distance left (VdtProfileFlight.braking_velocity).

#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// The share of the distance left that a reconversion is planned to stop in; the rest is closed
// at low speed by the distance guidance. At 0.92 a small aircraft's attitude-holding return
// still ran 28 m past the pad.
inline constexpr double kStopShare = 0.85;
// Short of the pad's centre the guidance aims at; the pad approach flies the last metres.
inline constexpr double kStopShortM = 2.0;
// The nacelles take a few seconds to stand up; this much of the entry speed is added before
// braking begins.
inline constexpr double kEntryS = 1.5;

struct Stop {
  double distance_m{};
  double time_s{};
};

// One measurement: the stop from an air speed.
struct StoppingRow {
  double speed_mps{};
  double distance_m{};
  double time_s{};

  // [speed m/s, distance m, time s]
  [[nodiscard]] static StoppingRow FromRecord(const foundation::records::Json& record);
};

// Distance and time to a stop by air speed, from measurements in rising speed.
class StoppingTable {
 public:
  // Throws std::invalid_argument unless there are two finite rows or more, the first is
  // standing still, speed and distance rise from row to row and the time never falls.
  explicit StoppingTable(std::vector<StoppingRow> rows);

  // The stop from an air speed.
  [[nodiscard]] Stop At(double speed_mps) const;
  // The air speed that stops in a distance: the exact inverse of the measured segments and of
  // the constant deceleration above them.
  [[nodiscard]] double SpeedAt(double distance_m) const;

  [[nodiscard]] const std::vector<StoppingRow>& Rows() const { return rows_; }
  // Above the measured speeds, the deceleration measured at the top goes on.
  [[nodiscard]] double TopDecelerationMps2() const { return top_deceleration_mps2_; }

 private:
  std::vector<StoppingRow> rows_;
  double top_deceleration_mps2_{};
};

// Ground distance to a stop from a ground speed with a wind along the track (positive behind).
[[nodiscard]] double GroundStop(const StoppingTable& table, double ground_speed_mps, double tailwind_mps);

// Extra ground distance if the wing keeps the entry crab while slowing.
[[nodiscard]] double CrosswindReserve(const StoppingTable& table, double ground_speed_mps, double tailwind_mps,
                                      double crosswind_mps);

// The ground speed from which the aircraft stops in a distance (the inverse of GroundStop).
[[nodiscard]] double GroundSpeedFor(const StoppingTable& table, double distance_m, double tailwind_mps,
                                    double highest_mps = 150.0);

// The name an aircraft's tables are kept under. The original Python drive ("python", or none
// named) owns the bare name; each additional drive has its own measured coastdown.
[[nodiscard]] std::string StoppingTableKey(const std::string& model, const std::optional<std::string>& engine);

// The measured tables of every aircraft, drive and return method, as read from
// data/simulation/vehicle_twin/stopping_distances.json.
class StoppingDistances {
 public:
  explicit StoppingDistances(foundation::records::Json document) : document_(std::move(document)) {}

  // The table of an aircraft and return method on its dynamics executor, else its automatic
  // one's; for an executor not yet measured, the earlier plant's; else nothing.
  [[nodiscard]] std::optional<StoppingTable> TableOf(const std::string& model, const std::string& mode,
                                                     const std::optional<std::string>& engine = std::nullopt) const;

 private:
  foundation::records::Json document_;
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
