#pragma once

// Who waits for whom, and where that comes back to where it began.
//
// Each rule of the traffic service lets one aircraft wait for another: for the pad, for the air over a deck, for a taxi way, for
// somebody who crosses. Such a wait ends when the other one has moved. Where the other one waits as well, and through others for
// the first, none of them ever moves. That is looked for here, whatever rules the waits come from.

#include <span>
#include <string>
#include <vector>

namespace aerodt::engine::simulation {

struct Wait {
  std::string who;
  std::string for_whom;
  bool by_order{};  // only an order of who goes first keeps it, nobody stands in its way
};

// The groups in which everybody waits for everybody else, at least through others. Each in alphabetical order, and the groups by
// their first member. Whoever only waits for somebody in a group does not belong to it.
[[nodiscard]] std::vector<std::vector<std::string>> WaitCycles(std::span<const Wait> waits);

}  // namespace aerodt::engine::simulation
