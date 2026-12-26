#pragma once

// What a timetable has to know of the ground before it is made: how long a flight needs to clear the roofs over its pads, and
// how long people walk and carriers drive at the stands.
//
// The same split into skids and wheels, the same bays and the same permitted ways as on the operating day. Only geometry is
// looked at, never an engine or a pilot.

#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <tuple>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/obstacle_source.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/engine/simulation/route_clearance.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/network_slots.hpp"
#include "aerodt/models/rotation_estimate.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"

namespace aerodt::solutions::aam::mission {

// ------------------------------------------------------------------------------------------------------ over the roofs

// The aircraft that the times of a route are worked out for. Which one really flies is decided later, stand by stand.
struct TimedAircraft {
  models::PlannedAircraft air_taxi;
  models::AircraftChoice choice;
  models::AircraftDoor door;
};

// Whole seconds that the vertical part of a flight takes at least; nothing where the plan has none.
struct VerticalSeconds {
  std::optional<std::int64_t> takeoff_s;
  std::optional<std::int64_t> landing_s;

  // Makes the vertical parts of an option as long as that and marks it as surveyed.
  void Raise(models::RotationOption& option) const;
};

// Surveys each lane once per timetable, before anybody assigns stands or charging windows. Not for several threads at once.
class PlanningSurvey {
 public:
  struct Sources {
    std::shared_ptr<const TimetablePorts> ports;
    std::shared_ptr<const engine::contracts::TerrainSource> terrain;    // may be null: nobody knows the ground
    engine::simulation::TerrainWindow terrain_window;                   // WindowOf(terrain), or nothing
    std::shared_ptr<const engine::contracts::ObstacleSource> obstacles;  // may be null: no buildings
    double landing_rate_mps{1.2};
    double turn_capture_m{models::kRouteCaptureM};
    models::OperatingProfile profile;
    std::shared_ptr<const TimedAircraft> aircraft;
  };
  explicit PlanningSurvey(Sources sources);

  // Why nobody can go up or come down over a pad of the network, by the pad's id. Only pads of the ports of this survey.
  [[nodiscard]] foundation::records::OrderedMap<std::string, std::string> BlockedPads(const models::RouteNetwork& network);

  // What a plan's takeoff and landing take when the lane is lifted over the roofs. `route`: the places it passes, pads
  // included. Throws std::invalid_argument, with the text the operator reads, when a shaft is blocked.
  [[nodiscard]] VerticalSeconds Clear(const models::FlightPlan& plan, const models::RouteNetwork& network,
                                      const std::vector<std::string>& route);
  // The same for a way that traffic management has approved, flown `layer_m` above the heights of the network.
  [[nodiscard]] VerticalSeconds ClearApproved(const std::string& origin, const std::string& destination,
                                              const models::RouteNetwork& network, const std::vector<std::string>& route,
                                              double layer_m);

 private:
  [[nodiscard]] double DeckAltitude(const std::string& port);
  [[nodiscard]] std::optional<double> Ground(double latitude_deg, double longitude_deg) const;
  [[nodiscard]] VerticalSeconds Vertical(const models::FlightPlan& plan, const models::ResolvedAirPath& supplied);

  Sources sources_;
  std::unordered_map<std::string, double> deck_altitudes_m_;
  engine::simulation::RouteClearance clearance_;
};

// ------------------------------------------------------------------------------------------------------ at the stands

// Any number of threads may ask one: what it worked out is kept.
class GroundVisits final : public models::GroundVisitSource {
 public:
  // The carriers' part of a visit, the longer one of the two nearest that get there.
  struct CarrierAccess {
    std::int64_t approach_s{};
    std::int64_t returning_s{};
    std::vector<std::string> carriers;
  };

  // `catalog` is asked when an aircraft names its airframe.
  GroundVisits(std::shared_ptr<const TimetablePorts> ports, models::CatalogSource catalog);

  [[nodiscard]] bool Fits(const std::string& vertiport, const std::string& asset_id, const std::string& stand,
                          const std::string& pad) override;
  [[nodiscard]] bool OnCarrier(std::int64_t seats, const std::string& aircraft_id, const std::string& asset_id) override;
  [[nodiscard]] double TaxiSpeed(double speed_mps, bool on_carrier) override;
  [[nodiscard]] std::optional<models::GroundService> Service(const std::string& vertiport,
                                                             const std::vector<std::string>& nodes, std::int64_t seats,
                                                             bool on_carrier, bool inbound) override;

  // Bounds the handling of a full cabin by the longer of a direct walk with the spacing of passengers and the observed service
  // at door and stair: no way around the obstacles of a deck is solved for every pedestrian of a timetable. 0 at a stand
  // without a boarding point.
  [[nodiscard]] std::int64_t WalkSeconds(const std::string& vertiport, const std::string& stand, std::int64_t seats,
                                         bool inbound) const;
  // Nothing when no carrier gets there and back.
  [[nodiscard]] std::optional<CarrierAccess> Access(const std::string& vertiport, const std::vector<std::string>& nodes,
                                                    bool inbound);

 private:
  using Way = std::tuple<std::string, std::vector<std::string>, bool>;

  [[nodiscard]] const TimetablePort& PortOf(const std::string& vertiport) const;
  [[nodiscard]] const engine::simulation::CarrierHomes& BaysOf(const std::string& vertiport);
  [[nodiscard]] std::optional<CarrierAccess> WorkOut(const std::string& vertiport, const std::vector<std::string>& nodes,
                                                     bool inbound);

  std::shared_ptr<const TimetablePorts> ports_;
  models::CatalogSource catalog_;
  std::mutex mutex_;  // for the two below; nothing is taken out of them
  std::map<std::string, engine::simulation::CarrierHomes> bays_;
  std::map<Way, std::optional<CarrierAccess>> access_;
};

}  // namespace aerodt::solutions::aam::mission
