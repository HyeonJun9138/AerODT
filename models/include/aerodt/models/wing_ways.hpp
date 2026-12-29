#pragma once

// The cheapest ways over a network on which an aircraft stays on its wing. A place that turns too sharply, or a leg too short
// for the curves at its ends (route_criteria.hpp), makes a way as much more costly as the time that is lost there. What a leg
// costs therefore depends on the one before it, so the search goes from leg to leg instead of from place to place.

#include <cstddef>
#include <limits>
#include <vector>

namespace aerodt::models {

class WingWays {
 public:
  struct Leg {
    std::size_t to{};
    double cost{};
    double length_m{};
    double leaving_deg{};   // the bearing at its start
    double arriving_deg{};  // and the one at its end
  };
  // A leg as it is flown on a way.
  struct Step {
    std::size_t from{};
    std::size_t leg{};  // which of the legs out of `from`
  };
  struct Way {
    std::size_t to{};
    double cost{};
    std::vector<Step> steps;
  };

  WingWays() = default;
  // The legs out of every place, which places are pads, and what a metre of cruise costs. Of two ways that cost the same, the
  // one to the place with the lower `rank` is gone on from first. A way leads over the pad of another deck only with
  // `over_pads`, and then only where nothing else joins the two.
  WingWays(std::vector<std::vector<Leg>> legs, std::vector<bool> pads, std::vector<std::size_t> rank, double cost_per_m,
           bool over_pads);

  // The cheapest way to each of the goals that can be reached, in the order in which the search first comes to them, and no
  // more than `enough` of them.
  [[nodiscard]] std::vector<Way> From(std::size_t start, const std::vector<bool>& goals,
                                      std::size_t enough = std::numeric_limits<std::size_t>::max()) const;

 private:
  // The turn from the leg `before` into the leg `step`, among all turns of the network; from standing when there is none.
  [[nodiscard]] std::size_t TurnInto(const Step& step, const Step* before) const;

  std::vector<std::vector<Leg>> legs_;
  std::vector<bool> pads_;
  std::vector<std::size_t> rank_;
  double cost_per_m_{1.0};
  bool over_pads_{};
  std::vector<std::vector<std::size_t>> arrival_;     // of every leg, which of the legs that lead to its end it is
  std::vector<std::vector<std::size_t>> first_turn_;  // of every leg, where the turns into it are counted from
  std::size_t turns_{};
};

}  // namespace aerodt::models
