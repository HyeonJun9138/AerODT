#pragma once

// How long an aircraft taxies over a vertiport's directed, metre-based deck, and what it is in the way of meanwhile.
//
//   TaxiSurface surface(port, 1.5);
//   if (const TimedTaxi* out = surface.Path("G1", "F1")) ... out->duration_s, out->claims ...

#include <cstddef>
#include <deque>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/route_airspace.hpp"
#include "aerodt/models/route_design.hpp"
#include "aerodt/models/vertiport_design.hpp"

namespace aerodt::engine::simulation {

// The stands aircraft may use: of the deck when one is drawn, else as many as the port has.
[[nodiscard]] std::vector<std::string> StandNames(const models::StudyVertiport& port);

// A way from a stand to a pad or back. The offsets of its claims count from its beginning.
struct TimedTaxi {
  double duration_s{};
  double clear_s{};  // until the place it leaves is free
  std::vector<models::EastNorth> points;
  std::vector<ReservationClaim> claims;
};

enum class SurfaceModel { kRepresentative, kGenerated, kSaved };
[[nodiscard]] std::string_view NameOf(SurfaceModel model);

// The ground of one vertiport with the reservations on it. One thread at a time.
class TaxiSurface {
 public:
  TaxiSurface(const models::StudyVertiport& port, double speed_mps);
  TaxiSurface(TaxiSurface&&) = default;
  TaxiSurface& operator=(TaxiSurface&&) = default;
  TaxiSurface(const TaxiSurface&) = delete;
  TaxiSurface& operator=(const TaxiSurface&) = delete;

  [[nodiscard]] SurfaceModel Model() const { return model_; }
  [[nodiscard]] bool HasSinglePad() const { return single_pad_; }
  // Null when there is no way. The answer stays where it is: the same way is the same object.
  [[nodiscard]] const TimedTaxi* Path(const std::string& start, const std::string& end);

 private:
  struct Part {
    models::EastNorth from;
    models::EastNorth to;
    double duration_s{};
    std::vector<ReservationCalendar*> conflicts;  // with a part of another edge, which it meets
  };
  struct Edge {
    std::string start;
    std::vector<Part> parts;
    ReservationCalendar* lane{};
  };
  [[nodiscard]] std::optional<TimedTaxi> WorkOut(const std::string& start, const std::string& end) const;

  double speed_mps_;
  bool single_pad_;
  SurfaceModel model_{SurfaceModel::kRepresentative};
  std::deque<ReservationCalendar> calendars_;  // stay where they are: claims point at them
  std::optional<TimedTaxi> representative_;
  double clearance_s_{};
  models::TaxiNetwork network_;
  std::vector<Edge> edges_;
  std::unordered_map<std::string, std::size_t> edge_index_;  // of two with one name the later
  std::map<std::pair<std::string, std::string>, std::optional<TimedTaxi>> paths_;
};

}  // namespace aerodt::engine::simulation
