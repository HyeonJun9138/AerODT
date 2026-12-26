#pragma once

// Stand-in for the operating software other teams supply: mission composition, observation
// analysis, storage placement and transmission control for one satellite.
//
// The twin's own copy of the rules in standin_functions.py. That file stays complete, because
// it is handed out with the link kit and runs on a verification PC or an engineering model;
// tests/web_live/test_sdc_seats.py holds the two together. Like it, these rules use nothing
// but the view. They are simple on purpose; the real software replaces them.

#include <cstddef>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

class StandInOperatingFunctions final : public engine::contracts::sdc::OperatingFunctions {
 public:
  // Observation analysis: a scene cloudier than this is not worth sending.
  static constexpr double kKeepBelowCloud = 0.6;
  // Storage placement: how many satellites hold a selected scene.
  static constexpr std::size_t kCopies = 2;
  // Mission composition: with this many scenes waiting, hand one to an idle neighbour.
  static constexpr std::size_t kBacklogToShare = 2;
  // Transmission control: forward only to a neighbour that reaches the ground this much sooner.
  static constexpr double kSoonerByS = 120.0;

  [[nodiscard]] std::vector<engine::contracts::sdc::Command> Decide(const engine::contracts::sdc::SatelliteView& view) override;
};

}  // namespace aerodt::solutions::satellite::mission_simulation
