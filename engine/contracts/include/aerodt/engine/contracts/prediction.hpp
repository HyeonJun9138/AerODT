#pragma once

// Immutable mission intent for a derived prediction, never a flight command.
// The same fields as the dataclasses in engine/contracts/prediction.py.
//
// Coordinates are (latitude degrees, longitude degrees, absolute altitude metres). State and intent are captured
// together, under the same session lock. Targets start at the pilot's active index, not at the nearest point on a route
// that may cross itself.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/field.hpp"

namespace aerodt::engine::contracts {

struct PredictionWaypoint {
  std::array<double, 3> start{};
  std::array<double, 3> end{};
  double speed_mps{};
  std::string phase;

  static constexpr auto Fields() {
    using Type = PredictionWaypoint;
    return std::tuple{Field{"start", &Type::start}, Field{"end", &Type::end}, Field{"speed_mps", &Type::speed_mps},
                      Field{"phase", &Type::phase}};
  }
  friend bool operator==(const PredictionWaypoint&, const PredictionWaypoint&) = default;
};

struct UamPredictionIntent {
  std::string entity_id;
  double state_time{};
  std::optional<std::string> mission_id;
  std::string phase;
  std::vector<PredictionWaypoint> waypoints;
  std::int64_t target_index{0};
  bool holding{false};
  double max_speed_mps{60.0};
  double climb_rate_mps{2.0};
  double descent_rate_mps{2.54};
  double landing_rate_mps{1.2};
  double approach_speed_mps{10.0};
  double hold_speed_mps{6.0};
  double brake_mps2{0.7};
  double reverse_speed_mps{8.0};
  double reverse_transition_s{20.0};
  double reverse_margin_m{100.0};
  double wing_recover_mps{26.0};

  static constexpr auto Fields() {
    using Type = UamPredictionIntent;
    return std::tuple{Field{"entity_id", &Type::entity_id},
                      Field{"state_time", &Type::state_time},
                      Field{"mission_id", &Type::mission_id},
                      Field{"phase", &Type::phase},
                      Field{"waypoints", &Type::waypoints},
                      Field{"target_index", &Type::target_index},
                      Field{"holding", &Type::holding},
                      Field{"max_speed_mps", &Type::max_speed_mps},
                      Field{"climb_rate_mps", &Type::climb_rate_mps},
                      Field{"descent_rate_mps", &Type::descent_rate_mps},
                      Field{"landing_rate_mps", &Type::landing_rate_mps},
                      Field{"approach_speed_mps", &Type::approach_speed_mps},
                      Field{"hold_speed_mps", &Type::hold_speed_mps},
                      Field{"brake_mps2", &Type::brake_mps2},
                      Field{"reverse_speed_mps", &Type::reverse_speed_mps},
                      Field{"reverse_transition_s", &Type::reverse_transition_s},
                      Field{"reverse_margin_m", &Type::reverse_margin_m},
                      Field{"wing_recover_mps", &Type::wing_recover_mps}};
  }
  friend bool operator==(const UamPredictionIntent&, const UamPredictionIntent&) = default;
};

}  // namespace aerodt::engine::contracts
