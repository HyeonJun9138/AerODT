#pragma once

// Operating rules of the ISDC close cluster, for its representative missions (missions.py).
//
// Four satellites with the roles the scenario viewer gives them: A images and keeps each
// original, B keeps copy 1 and relays, C keeps copy 2, D is the one that talks to the ground.
// Like the stand-in rules (standin_functions.hpp) they see nothing but one satellite's view,
// here with the routes the run works out over the links that are up, and they need no library.
// The rules are simple on purpose and are written out below.
//
//     observation analysis  a scene is analysed as it comes in, one at a time. A scene of a
//                           watched place shows its event and raises an alert (the stand-in scene
//                           is a description, so the watch list stands in for what the image
//                           selection AI would see); the alert is urgent unless told otherwise
//     transmission control  what is kept and not yet on the ground goes to D: from A by way of B,
//                           and round the links that are down when that way is cut. A sends a copy
//                           of an original and keeps it, a relay hands on what it carries, D sends
//                           it down while a station is in view. The run sends urgent data first
//     storage placement     what has reached the ground stays in orbit on three satellites, the
//                           original and two copies. A copy lost with a failed satellite is made
//                           again on the next one in reach, by the holder nearest to it

#include <array>
#include <cstddef>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

// Each rule can be turned off, to see what it was there for.
struct ClusterRules {
  std::set<std::string> watch;  // target ids whose scenes show an event
  bool urgent{true};            // the alert of an event goes before other data
  bool reroute{true};           // data go round a link that is down instead of waiting for it
  bool rereplicate{true};       // a copy that was lost is made again
};

class ClusterFunctions final : public engine::contracts::sdc::OperatingFunctions {
 public:
  // Observation analysis: as the stand-in rules.
  static constexpr double kKeepBelowCloud = 0.6;
  // Storage placement: the original and two copies.
  static constexpr std::size_t kHolders = 3;
  static constexpr std::string_view kImaging = "SAT-A";
  static constexpr std::string_view kRelay = "SAT-B";
  static constexpr std::string_view kDownlink = "SAT-D";
  // Where copies go, in this order.
  static constexpr std::array<std::string_view, 4> kKeepers{"SAT-B", "SAT-C", "SAT-D", "SAT-A"};

  explicit ClusterFunctions(ClusterRules rules = {}) : rules_(std::move(rules)) {}

  [[nodiscard]] std::vector<engine::contracts::sdc::Command> Decide(const engine::contracts::sdc::SatelliteView& view) override;
  [[nodiscard]] const ClusterRules& Rules() const { return rules_; }

 private:
  ClusterRules rules_;
};

}  // namespace aerodt::solutions::satellite::mission_simulation
