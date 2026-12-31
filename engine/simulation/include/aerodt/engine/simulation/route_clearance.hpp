#pragma once

// A planned flight over the real ground and between the real buildings.
//
// A plan says how high a flight is above a deck, above the ground or above the sea. Here those heights become metres above
// the ellipsoid, and the path is lifted over every roof that stands close to the lane it is flown in. The roofs come from an
// ObstacleSource, the ground from a TerrainSource; neither has to know the whole area.

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/obstacle_source.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/height_datum.hpp"
#include "aerodt/models/scheduled_route.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {
struct FlightPlan;  // flight_plan.hpp
struct PlanPoint;
struct ResolvedAirPath;  // route_network.hpp
}  // namespace aerodt::models

namespace aerodt::engine::simulation {

// ---------------------------------------------------------------------------------------------------------- heights

// Metres above the ellipsoid of the ground at a place, or nothing where nobody knows it.
using GroundHeight = std::function<std::optional<double>(double latitude_deg, double longitude_deg)>;
// Metres above the ellipsoid of a vertiport's deck.
using DeckAltitude = std::function<double(const std::string& vertiport)>;

// The ground that a terrain source knows. No terrain at all is normal, and one that fails must never stop the day: both
// know nothing.
[[nodiscard]] std::optional<double> SampleHeight(const contracts::TerrainSource* terrain, double latitude_deg,
                                                 double longitude_deg);

// The altitude of a deck, from the same samples of its footprint as the actual flight. Ground that nobody knows is 0.
[[nodiscard]] double DeckHeight(const models::VertiportLayout& layout, const GroundHeight& ground);

// A planned height as metres above the ellipsoid. `unknown_ground_m` stands in for ground that nobody knows.
[[nodiscard]] double ResolveHeight(double altitude_m, const models::HeightDatum& datum, double latitude_deg,
                                   double longitude_deg, double unknown_ground_m, const DeckAltitude& deck_at,
                                   const GroundHeight& ground);

// Seconds to come down this far onto a pad: the pilot's final commanded sink rate, clamp(0.25 * height, 0.18, rate),
// followed by its two seconds of observed contact, integrated. No recorded landing is used. The rate is above zero.
[[nodiscard]] double VerticalLandingSeconds(double height_m, double rate_mps);

// How high over its deck an aircraft hovers so that the straight way from there out to `far`, or in from `far`, passes the roofs
// beside it with `kRoofMarginM` to spare: `hover_m` where that is enough, else a multiple of five metres that never lies above
// `far`. The altitude of `deck` is that of the deck itself. A place whose roof or ground nobody knows asks for nothing.
[[nodiscard]] double HoverOverRoofs(const contracts::ObstacleSource& obstacles, const GroundHeight& ground, const Geodetic& deck,
                                    const Geodetic& far, double hover_m);

// --------------------------------------------------------------------------------------------------------- clearance

inline constexpr double kRoofMarginM = 30.0;      // between a roof and the path ...
inline constexpr double kTrackingMarginM = 15.0;  // ... and how far a pilot may be off that
inline constexpr double kSampleM = 50.0;
inline constexpr double kHoverSampleM = 10.0;  // along the straight way in or out of a deck ...
inline constexpr double kHoverSideM = 15.0;    // ... and how far beside it a roof counts: half a wing span and the pilot's error
inline constexpr double kHoverWayShare = 0.8;  // the rest of that way is as high as the route itself
// Sample finely even along a long straight; hand the pilot only needed changes of slope, well separated compared to its
// normal 150 m waypoint capture.
inline constexpr double kProfileSpanM = 500.0;
inline constexpr double kClimbSlope = 0.05;
inline constexpr double kDescentSlope = 0.06;
inline constexpr double kPadRadiusM = 15.0;
inline constexpr std::int64_t kDemPostsPerDegree = 3600;  // of the terrain package

// The highest ground in a whole window of posts, read at once. Nothing when such a reader cannot be used.
using TerrainWindow = std::function<std::optional<contracts::TerrainPeak>(const contracts::PostWindow& window)>;
// The reader of a terrain source; it cannot be used when a file of the source cannot be read. No reader without a source.
[[nodiscard]] TerrainWindow WindowOf(std::shared_ptr<const contracts::TerrainSource> terrain);

// The ground of a flight's two decks, for the places under its climb and its descent that nobody knows.
struct PadGround {
  double takeoff_m{};
  double landing_m{};
};

// How high a flight has to be along one straight stretch.
struct StretchFloor {
  double height_m{};  // -infinity: no roof is close
  std::int64_t covered_samples{};
  std::int64_t samples{};
  std::int64_t terrain_fallback_samples{};
};

// Lifts flights over the buildings of one area. It remembers what it has surveyed, so make one for a day and keep it while its
// sources stay the same. Not for several threads at once: each has one of its own.
//
// Where a survey has to be complete (ObstacleSource::RequireCoverage), std::invalid_argument says which place nobody knows,
// in the words the operator reads.
class RouteClearance {
 public:
  // `capture_m` is how far from a waypoint the pilot turns to the next one. The posts of the ground are read through
  // `terrain_window` as long as it can be used, else one by one through `ground`.
  RouteClearance(std::shared_ptr<const contracts::ObstacleSource> obstacles, GroundHeight ground, double capture_m,
                 TerrainWindow terrain_window = {});

  // How far beside the path roofs count: the shortcut at a captured turn and room for the airframe.
  [[nodiscard]] double SideM() const { return side_m_; }
  [[nodiscard]] bool RequireCoverage() const { return require_coverage_; }

  // The highest ground around a place, and whether part of it is not known; then it is at least `unknown_ground_m`.
  [[nodiscard]] contracts::TerrainPeak GroundPeak(double latitude_deg, double longitude_deg, double radius_m,
                                                  double unknown_ground_m) const;

  // What clears the roofs along a straight line; the heights of its two ends do not count.
  [[nodiscard]] StretchFloor FloorAlong(const Geodetic& a, const Geodetic& b, double unknown_ground_m) const;

  // The vertical shaft over a pad must be usable before any corridor is chosen: throws std::invalid_argument when a roof
  // close by reaches the deck.
  [[nodiscard]] BuildingClearance CheckPad(double latitude_deg, double longitude_deg, double deck_m, double unknown_ground_m,
                                           std::string_view label) const;

  // Checks the pads of a flight and lifts its climb, cruise and descent where a roof needs it, with the ends of the two
  // vertical legs. It writes how that was done into each phase. The phases are still being built and nobody else holds them;
  // one that gets another path is replaced by a new phase, the others stay the same objects.
  void Protect(std::vector<std::shared_ptr<Phase>>& phases, double unknown_ground_m, const PadGround& pad_ground) const;

 private:
  // What was asked, as the bits of its numbers, and the answers to it.
  using Question = std::array<std::uint64_t, 5>;
  struct QuestionHash {
    [[nodiscard]] std::size_t operator()(const Question& question) const;
  };
  template <typename Answer>
  using Answers = std::unordered_map<Question, Answer, QuestionHash>;

  [[nodiscard]] std::optional<double> RoofWithin(double latitude_deg, double longitude_deg, double radius_m) const;
  [[nodiscard]] contracts::TerrainPeak PeakIn(const contracts::PostWindow& window) const;
  [[nodiscard]] contracts::TerrainPeak ReadPeak(const contracts::PostWindow& window) const;
  [[nodiscard]] StretchFloor Survey(const Geodetic& a, const Geodetic& b, double unknown_ground_m) const;
  void CheckPads(const std::vector<std::shared_ptr<Phase>>& phases, const PadGround& pad_ground) const;

  std::shared_ptr<const contracts::ObstacleSource> obstacles_;
  GroundHeight ground_;
  TerrainWindow terrain_window_;
  mutable bool reads_windows_;  // until the reader could not be used once
  bool require_coverage_;
  double side_m_;
  // Many flights share corridor links even when their gates, times and aircraft differ, and a place where an aircraft could
  // wait is looked at again and again.
  mutable Answers<StretchFloor> stretches_;
  mutable Answers<contracts::TerrainPeak> peaks_;
};

// ------------------------------------------------------------------------------------------------------------ flights

// Metres above the ellipsoid of a point of a plan.
using PlannedAltitude = std::function<double(const models::PlanPoint& point)>;

// The phases of a planned flight, without the charge at its end: the turnaround is the schedule's business, not the plan's.
// The cruise lies in the right-hand half of its corridor, at most a quarter of the narrowest one of `supplied` off the
// centreline (null: the network's own way, corridors of the ordinary width). With `decks` the climb and the descent lie in theirs
// as well. With a clearance the path is lifted before anybody times either end of it.
[[nodiscard]] PhaseList ProjectedPhases(const models::FlightPlan& plan, const models::ResolvedAirPath* supplied,
                                        const PlannedAltitude& altitude_of, const DeckAltitude& deck_at,
                                        const RouteClearance* clearance,
                                        const std::optional<models::DeckPair>& decks = std::nullopt);

}  // namespace aerodt::engine::simulation
