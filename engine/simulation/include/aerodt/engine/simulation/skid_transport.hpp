#pragma once

// The robots that carry aircraft on skids over a deck ("KADA"). All distances are metres on the deck, in north/east order.
//
// The empty robot uses the taxi leg between a gate-side pocket and the pickup. The loaded robot follows the aircraft's
// authorised ground motion, never a second integrator. Which robot takes which aircraft is decided by the engine; nothing
// here knows the time of day.

#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/foundation/geodesy/ground_point.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/deck_ground.hpp"
#include "aerodt/models/ground_routes.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::GroundPoint;

inline constexpr double kCarrierLiftM = 0.18;
inline constexpr double kCarrierGripS = 2.0;
inline constexpr double kCarrierLiftS = 3.0;
// The robot goes straight in under the skids and straight out from under them over this distance.
inline constexpr double kCarrierClearM = 7.0;
inline constexpr double kCarryMps = 2.5;
// Measured from the aircraft datum. The offset, bridge and outside corners occupy 4.3 m. Leave an additional 1.2 m for
// passing traffic on the deck.
inline constexpr double kEmptyCarrierRadiusM = 5.5;

struct CarrierSpeeds {
  double empty_mps{3.0};
  double dock_mps{1.2};
  double loaded_mps{kCarryMps};

  friend bool operator==(const CarrierSpeeds&, const CarrierSpeeds&) = default;
};
// Of a flight flown by hand. Scheduled transport keeps its dispatch and reservation timings.
inline constexpr CarrierSpeeds kManualCarrierSpeeds{4.0, 1.75, 3.25};

// Whether this aircraft stands on skids. Of the kp2a about every second one does: the same split as visual_variants.js draws.
[[nodiscard]] bool OnSkids(std::string_view asset_id, std::string_view aircraft_id);

// ------------------------------------------------------------------------------------------ where the robots wait

// What the robots need of a deck. Points of the layout are moved by `origin`: 0 for a port in its own frame.
struct CarrierDeck {
  const models::DeckGround& ground;
  const models::TaxiwayGraph& taxiways;
  GroundPoint origin{};
};

struct CarrierHome {
  GroundPoint bay_m;
  std::string junction_id;  // where its way joins the taxiways
  double heading_deg{};

  friend bool operator==(const CarrierHome&, const CarrierHome&) = default;
};
using CarrierHomes = foundation::records::OrderedMap<std::string, CarrierHome>;

// Stable home pockets beside gate branches, spread along the deck, by the robot ("VP001-K01").
// Throws std::invalid_argument, with the text the user is shown, when a robot finds no place.
[[nodiscard]] CarrierHomes CarrierBays(std::string_view vertiport_id, const CarrierDeck& deck);

// ------------------------------------------------------------------------------------- the way of an empty robot

// From its bay to the centre of a pad; nothing when the taxiways do not lead there.
[[nodiscard]] models::RouteGeometryPtr WayToPad(const CarrierDeck& deck, const CarrierHome& home, const GroundPoint& pad_m);

// Somebody on the deck whom a robot may not cross: the stretch of a route that is theirs, or a place (a route of one point).
struct CarrierTraffic {
  std::string key;
  models::RouteGeometryPtr route;
  double radius_m{};
  double start_m{};
  double end_m{};
};

struct CarrierPlace {
  GroundPoint point_m;
  double heading_deg{};
  double travel_m{};  // along the way
};

// Approach or withdrawal on the skid axis. An omnidirectional base can crab at the junction. Never changes.
class EmptyRun {
 public:
  // `route` leads from the bay to the axis in front of the aircraft. A run that is `returning` is driven backwards.
  EmptyRun(std::span<const GroundPoint> route, const GroundPoint& target, double heading_deg, double bay_heading_deg, bool returning,
           const CarrierSpeeds& speeds = {});

  // Seconds since the run began.
  [[nodiscard]] CarrierPlace At(double elapsed_s) const;
  // The stretch of the corridor that is still to be driven. The last seven metres under the skids are part of the same
  // crossing.
  [[nodiscard]] models::ArcInterval Remaining(double elapsed_s) const;
  // Who is in the way, sorted. Admission only: existing aircraft authorities and entered crossings have priority.
  // `overlaps` is the owner's table of pairs of routes; the same few pairs are asked about tick after tick.
  [[nodiscard]] std::vector<std::string> BlockedBy(std::span<const CarrierTraffic> traffic, models::RouteOverlapTable& overlaps) const;

  [[nodiscard]] const std::vector<GroundPoint>& Path() const { return path_; }  // from the bay to the axis
  [[nodiscard]] const std::vector<double>& Marks() const { return marks_m_; }   // the metres to each point of it
  [[nodiscard]] const models::RouteGeometryPtr& Corridor() const { return corridor_; }  // the path and the way under the skids
  [[nodiscard]] const GroundPoint& Target() const { return target_; }
  [[nodiscard]] double HeadingDeg() const { return heading_deg_; }
  [[nodiscard]] double BayHeadingDeg() const { return bay_heading_deg_; }
  [[nodiscard]] bool Returning() const { return returning_; }
  [[nodiscard]] double TravelS() const { return travel_s_; }
  [[nodiscard]] double DockS() const { return dock_s_; }
  [[nodiscard]] double DurationS() const { return travel_s_ + dock_s_; }

 private:
  GroundPoint target_;
  double heading_deg_;
  double bay_heading_deg_;
  bool returning_;
  std::vector<GroundPoint> path_;
  std::vector<double> marks_m_;
  double travel_s_;
  double dock_s_;
  models::RouteGeometryPtr corridor_;
};

// ------------------------------------------------------------------------------------------------- one transfer

// `kSecured`: gripped and still on the deck, while people board. `kLoaded` and `kParked` last until somebody ends them.
enum class CarrierPhase { kApproach, kEngage, kSecured, kLift, kLoaded, kLower, kRelease, kClear, kParked };

[[nodiscard]] std::string_view NameOf(CarrierPhase phase);  // "approach"
[[nodiscard]] CarrierPhase CarrierPhaseOf(std::string_view name);  // throws std::invalid_argument for another name

// This home has no permitted approach and return for this assignment.
class CarrierRouteUnavailable : public foundation::records::Problem {
 public:
  CarrierRouteUnavailable();
};

struct GroundObstacle {
  GroundPoint point_m;
  double radius_m{};
};

// A robot as the layout is drawn: east and north.
struct CarrierOnDeck {
  models::EastNorth position;
  double heading_deg{};
  std::vector<models::EastNorth> remaining;
};

struct SkidAssignment {
  std::string equipment;
  std::span<const GroundPoint> line;  // the aircraft's taxi path, as it will drive it
  bool inbound{};                     // from the pad to the stand
  double heading_deg{};               // of the aircraft
  bool board{};                       // people board between the grip and the lift; of a departure only
};

// A single assignment, from a pool bay to pickup and back via a deck branch.
//
// Usable without an engine: the plan of a day and a flight flown by hand make their own.
class SkidTransfer {
 public:
  // Without a home the robot waits in a pocket beside the gate end of the line. Throws CarrierRouteUnavailable when the
  // taxiways do not lead from the home to both ends and back, std::invalid_argument for a line that is too short.
  SkidTransfer(const SkidAssignment& assignment, const CarrierDeck& deck, const std::optional<CarrierHome>& home,
               const CarrierSpeeds& speeds = {});

  // Where the job stands. The owner writes both: it ends `kSecured` by setting `kLift`, and holds a robot that may not leave
  // yet at the end of `kRelease`.
  CarrierPhase phase{CarrierPhase::kApproach};
  double elapsed_s{};

  // Of the present phase; 0 for one that lasts until somebody ends it.
  [[nodiscard]] double DurationS() const;
  // Until the robot is back in its bay, with nobody in its way: from now on, or from when the aircraft stands where it is taken to.
  [[nodiscard]] double LeavesInS() const;
  // A step never passes the end of a phase. In an approach or a withdrawal the whole step is refused when it meets an
  // obstacle: the robot stands.
  void Advance(double seconds, std::span<const GroundObstacle> obstacles = {});
  // The aircraft is where it was taken to. Manual taxi can finish off the nominal centre: back straight out of the actual skid
  // contact at `position` before turning onto the reserved return path.
  void Unload(double heading_deg, const std::optional<GroundPoint>& position = std::nullopt);

  // The robot from the aircraft it belongs to, which has driven `distance_m` of its path.
  [[nodiscard]] contracts::SkidCarrierPose Sample(const GroundPoint& aircraft, double heading_deg, double distance_m = 0.0) const;
  // The current contact point and the rest of its way.
  [[nodiscard]] CarrierOnDeck DeckPosition(const GroundPoint& aircraft, double heading_deg, double distance_m) const;

  [[nodiscard]] const std::string& Equipment() const { return equipment_; }
  [[nodiscard]] bool Inbound() const { return inbound_; }
  [[nodiscard]] bool Board() const { return board_; }
  [[nodiscard]] bool Reverse() const { return reverse_; }  // the aircraft leaves tail first
  [[nodiscard]] const GroundPoint& Bay() const { return bay_; }
  [[nodiscard]] double BearingDeg() const { return bearing_deg_; }  // in the bay
  [[nodiscard]] const CarrierSpeeds& Speeds() const { return speeds_; }
  [[nodiscard]] const std::vector<GroundPoint>& Line() const { return line_; }  // from the stand to the pad, both ways
  [[nodiscard]] const std::shared_ptr<const EmptyRun>& Run() const { return run_; }  // another one after Unload

 private:
  [[nodiscard]] std::shared_ptr<const EmptyRun> RunTo(bool pad, double heading_deg, bool returning) const;

  CarrierSpeeds speeds_;
  std::string equipment_;
  bool board_;
  bool inbound_;
  std::vector<GroundPoint> line_;
  std::vector<double> marks_m_;
  GroundPoint bay_;
  double bearing_deg_{};
  double join_m_{};  // without a home: where the pocket's way meets the line
  bool has_home_;
  std::vector<GroundPoint> gate_way_;  // with one: from the bay to the last junction before the stand ...
  std::vector<GroundPoint> pad_way_;   // ... and before the pad
  bool reverse_{};
  std::shared_ptr<const EmptyRun> run_;
};

}  // namespace aerodt::engine::simulation
