#pragma once

// The ground a flight is over and what stands on it.
//
// Flight models know one level ground at the height of the pad. A place whose ground is not level says how far it stands above
// or below the pad: that decides how high a roof really is, where a hillside is flown into and how high a return has to fly.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/models/landmark_shape.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_records.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_surroundings.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// Ground up to this far above the level of the pad is flown over and landed on as if it were level: the picture sets the
// aircraft on the real surface. An aircraft a metre further under the real ground has flown into a hillside.
inline constexpr double kGroundRideM = 5.0;

class FlyingField {
 public:
  // A building of the register as an obstacle.
  struct Roof {
    std::size_t building{};
    models::PlanBounds bounds{};
    double top_m{};                        // above the level of the pad
    const models::LandmarkShape* shape{};  // of a landmark, which is touched where it really is
  };

  explicit FlyingField(FlightSite site, std::shared_ptr<const FlightSurroundings> surroundings = nullptr);

  [[nodiscard]] const FlightSite& Site() const { return site_; }
  [[nodiscard]] const FlightSurroundings* Surroundings() const { return surroundings_.get(); }
  [[nodiscard]] const std::vector<Roof>& Roofs() const { return roofs_; }
  [[nodiscard]] const std::vector<Landmark>& Landmarks() const { return landmarks_; }

  // Metres the ground stands above the level of the pad. Nothing where it is not known, which is not the same as level.
  [[nodiscard]] std::optional<double> TerrainRise(double north_m, double east_m) const;
  // The same, level where it is not known, as the flight model has it.
  [[nodiscard]] double GroundRise(double north_m, double east_m) const;

  // What an aircraft of this reach strikes at a point, if anything: the label of a building or the name of a landmark.
  [[nodiscard]] std::optional<std::string> ObstacleAt(double north_m, double east_m, double altitude_m, double reach_m) const;
  // What it struck on its way between two moments.
  [[nodiscard]] std::optional<std::string> ObstacleBetween(const engine::contracts::AircraftState& before,
                                                           const engine::contracts::AircraftState& now, double reach_m) const;

  // Where a way is looked at for high ground: below it, or as far to both sides as for the roofs. A wing passes fast, and not
  // always over the middle of its way.
  enum class Ground { kBelow, kBeside };

  // The highest thing under the straight way back to the pad, ground or roof. 0 on a level field with a few buildings: a
  // return flies there at the height the site names.
  [[nodiscard]] double HighestOnTheWayHome(double north_m, double east_m, double reach_m, Ground ground = Ground::kBelow) const;

  // The highest thing under the straight way between two places, ground or roof, above the level of the pad.
  [[nodiscard]] double HighestBetween(const PlanPoint& from, const PlanPoint& to, double reach_m,
                                      Ground ground = Ground::kBelow) const;

  // Every building whose bounds may reach into a box of the field, until `visit` answers true.
  template <typename Visit>
  void VisitNear(const models::PlanBounds& box, Visit&& visit) const;

  // A long register is searched by squares of the plan, a short one from its beginning to its end.
  [[nodiscard]] bool SearchesBySquares() const { return by_squares_; }
  void SearchOneByOne() { by_squares_ = false; }

 private:
  struct Squares {
    std::int64_t south{};
    std::int64_t north{};
    std::int64_t west{};
    std::int64_t east{};
  };
  struct SquareHash {
    std::size_t operator()(const std::pair<std::int64_t, std::int64_t>& square) const {
      return static_cast<std::size_t>(static_cast<std::uint64_t>(square.first) * 1000003U +
                                      static_cast<std::uint64_t>(square.second));
    }
  };
  [[nodiscard]] static Squares SquaresOf(const models::PlanBounds& box);
  // Whether an aircraft at this place and height touches the building, by its outline or its true shape.
  [[nodiscard]] bool Touches(const Roof& roof, double north_m, double east_m, double altitude_m, double reach_m) const;
  [[nodiscard]] std::string NameOf(const Roof& roof) const;

  FlightSite site_;
  std::shared_ptr<const FlightSurroundings> surroundings_;
  std::vector<Landmark> landmarks_;
  std::vector<Roof> roofs_;
  bool by_squares_{};
  std::vector<Squares> covered_;  // by each roof
  std::unordered_map<std::pair<std::int64_t, std::int64_t>, std::vector<std::size_t>, SquareHash> squares_;
};

template <typename Visit>
void FlyingField::VisitNear(const models::PlanBounds& box, Visit&& visit) const {
  if (!by_squares_) {
    for (const Roof& roof : roofs_) {
      if (visit(roof)) return;
    }
    return;
  }
  const Squares wanted = SquaresOf(box);
  for (std::int64_t i = wanted.south; i <= wanted.north; ++i) {
    for (std::int64_t j = wanted.west; j <= wanted.east; ++j) {
      const auto found = squares_.find({i, j});
      if (found == squares_.end()) continue;
      for (const std::size_t index : found->second) {
        // A building over several squares counts in the first of them.
        const Squares& own = covered_[index];
        if (i != std::max(wanted.south, own.south) || j != std::max(wanted.west, own.west)) continue;
        if (visit(roofs_[index])) return;
      }
    }
  }
}

}  // namespace aerodt::solutions::aam::flight_simulation
