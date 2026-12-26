#pragma once

// People on a vertiport's deck round one standing aircraft: the passengers' walk between their stand's lounge, the
// aircraft's door and their seats, how long that takes, and the walks of the stand's ground crew.
//
// A fixed schedule made with the flight plan, not crowd physics. The operation reads only its times: an aircraft may
// not roll before `duration_s`, charging starts after getting off. The rest is drawn.
//
// Nothing here keeps anything between two calls.

#include <cstdint>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// ---------------------------------------------------------------------------------------------------- places

// Metres from the layout's frame, as the layout gives every point.
struct EastNorth {
  double east_m{};
  double north_m{};
};

// The same metres turned by the deck's heading: in the deck's own axes rooms and cabinets are upright boxes.
struct DeckPoint {
  double x_m{};
  double y_m{};

  friend bool operator==(const DeckPoint&, const DeckPoint&) = default;
};

// How far something reaches along those axes.
struct DeckSize {
  double x_m{};
  double y_m{};
};

// A place as the display takes it.
using foundation::geodesy::LonLat;

// Ahead of an aircraft's place on its stand, and to its right.
struct AircraftPoint {
  double forward_m{};
  double right_m{};
};

// ------------------------------------------------------------------------------- what the layout says of a deck

// A field that a layout or an asset record of an earlier day may lack. Only a walk that needs it misses it: reading
// one that is not there throws MissingField with its name.
template <typename T>
class StoredField {
 public:
  explicit constexpr StoredField(const char* name) : name_(name) {}
  StoredField& operator=(T value) {
    value_ = std::move(value);
    return *this;
  }

  [[nodiscard]] const char* Name() const { return name_; }
  [[nodiscard]] explicit operator bool() const { return value_.has_value(); }
  [[nodiscard]] const T& operator*() const {
    if (!value_) throw foundation::records::MissingField(name_);
    return *value_;
  }
  [[nodiscard]] const T* operator->() const { return &**this; }

 private:
  const char* name_;
  std::optional<T> value_;
};

// The room at a stand where its passengers and its ground crew wait, with the lift and the stair down inside it.
struct StandLounge {
  struct Stair {
    StoredField<EastNorth> top{"top"};
    StoredField<EastNorth> bottom{"bottom"};
    StoredField<double> drop_m{"drop_m"};  // how far below the deck the flight that shows takes a head
  };
  struct Lift {
    StoredField<EastNorth> inside{"inside"};
    StoredField<EastNorth> door{"door"};
  };
  struct CrewPlaces {
    StoredField<std::vector<EastNorth>> spots{"spots"};  // one per CrewRole
    StoredField<std::vector<EastNorth>> way{"way"};      // from there to just outside the door
    StoredField<double> bearing_deg{"bearing_deg"};
  };

  StoredField<std::vector<EastNorth>> corners{"corners_m"};
  StoredField<EastNorth> door{"door_m"};        // the middle of the doorway to the stand
  StoredField<EastNorth> outside{"outside_m"};  // just outside it: where every walk over the deck begins or ends
  StoredField<std::vector<EastNorth>> aisle{"aisle_m"};  // from inside the door round to the head of the stair
  StoredField<Stair> stair{"stair_m"};
  StoredField<std::vector<EastNorth>> queue{"queue_m"};
  StoredField<double> queue_bearing_deg{"queue_bearing_deg"};
  std::optional<Lift> lift;                                    // nothing in a layout made before there were lifts
  StoredField<std::vector<EastNorth>> lift_way{"lift_way_m"};  // from the lift's door to the queue
  std::optional<CrewPlaces> crew;                              // likewise
};

// What boarding and the ground crew read of a vertiport layout.
struct BoardingDeck {
  struct Frame {
    StoredField<double> latitude_deg{"latitude"};
    StoredField<double> longitude_deg{"longitude"};
    double heading_deg{};  // clockwise from north
  };
  struct Stand {
    StoredField<std::string> id{"id"};
    StoredField<EastNorth> center{"center_m"};
    double radius_m{};  // 0: not known
  };
  // Where people come out at a stand: a lounge, or in older layouts a shelter of `size` metres.
  struct BoardingPoint {
    StoredField<std::string> id{"id"};
    StoredField<std::string> gate{"gate"};
    StoredField<EastNorth> center{"center_m"};
    StoredField<DeckSize> size{"size_m"};
    std::optional<StandLounge> lounge;
  };
  struct Charger {
    StoredField<EastNorth> center{"center_m"};
    StoredField<double> radius_m{"radius_m"};
  };
  struct Platform {
    StoredField<std::vector<EastNorth>> corners{"corners_m"};
  };

  StoredField<Frame> frame{"frame"};
  StoredField<std::vector<Stand>> stands{"gates"};
  std::vector<BoardingPoint> boarding_points;
  std::vector<Charger> chargers;
  StoredField<Platform> platform{"platform"};

  [[nodiscard]] static BoardingDeck FromRecord(const foundation::records::Json& layout);

  // Nothing when the layout has none for the stand; layouts without boarding points are still flown.
  [[nodiscard]] const BoardingPoint* PointOf(std::string_view gate) const;
  [[nodiscard]] const Stand* StandOf(std::string_view gate) const;
};

// ----------------------------------------------------------------------------- what an aircraft says of its door

// The measured movement up the aircraft's stair and into a seat.
struct SeatMotion {
  struct Seat {
    StoredField<std::string> figure{"figure"};
    StoredField<double> forward_m{"forward_m"};
    StoredField<double> right_m{"right_m"};
    StoredField<double> facing_deg{"facing_deg"};
  };

  StoredField<double> run_m{"run_m"};  // how far the stair reaches out over the deck
  StoredField<std::int64_t> treads{"treads"};
  StoredField<double> step_s{"step_s"};
  StoredField<double> aisle_mps{"aisle_mps"};
  StoredField<double> seat_s{"seat_s"};
  StoredField<double> seat_top_m{"seat_top_m"};
  StoredField<std::vector<Seat>> seats{"seats"};
};

// The way from the door sill to each seat.
struct CabinPath {
  struct EntryStep {
    double forward_m{};
    double outboard_m{};  // on the door's own side
    double height_m{};
  };

  StoredField<double> floor_height_m{"floor_height_m"};
  std::vector<EntryStep> entry;
  std::vector<AircraftPoint> seat_approaches;
  std::optional<double> walk_height_m;  // the room a walking figure has in there
  std::optional<double> walk_width_m;
  std::optional<SeatMotion> boarding;
};

// `ground_door` of an aircraft's asset record. The defaults are those of an aircraft that says nothing.
struct AircraftDoor {
  struct Skid {
    double rear_m{}, left_m{}, front_m{}, right_m{};
  };

  double forward_m{0.3};
  double right_m{1.1};
  double height_m{};
  bool walk_visible{true};    // false: the model has no door to walk to, nobody is shown
  bool exterior_only{false};  // people are shown as far as the door, the cabin is not modelled
  std::vector<std::vector<AircraftPoint>> footprint;  // the aircraft's pieces at walking height, each convex
  std::vector<Skid> skids;
  std::optional<CabinPath> cabin;

  [[nodiscard]] static AircraftDoor FromRecord(const foundation::records::Json& ground_door);
};

// ------------------------------------------------------------------------------------------ walks over a deck

inline constexpr double kWalkMps = 1.15;
inline constexpr double kAircraftMarginM = 0.35;  // how close a walk passes the aircraft's pieces
inline constexpr double kCrewClearM = 0.45;       // where somebody stands is this far outside the aircraft's grown footprint

struct DeckBox {
  double min_x_m{};
  double min_y_m{};
  double max_x_m{};
  double max_y_m{};

  [[nodiscard]] bool Contains(DeckPoint p) const {  // its edge included
    return min_x_m <= p.x_m && p.x_m <= max_x_m && min_y_m <= p.y_m && p.y_m <= max_y_m;
  }
};

// A convex outline, counter-clockwise: a piece of a standing aircraft, grown by the room a walk keeps from it.
using DeckRing = std::vector<DeckPoint>;

struct DeckObstacles {
  std::vector<DeckBox> boxes;  // rooms, shelters and charging cabinets, grown for passing
  DeckBox bounds;              // how far people may walk
};

// `point` turned clockwise by `degrees`.
[[nodiscard]] DeckPoint Turned(DeckPoint point, double degrees);

// Between the layout's metres, the deck's own axes and the earth.
class DeckAxes {
 public:
  explicit DeckAxes(const BoardingDeck::Frame& frame);

  [[nodiscard]] DeckPoint ToDeck(EastNorth place) const;
  [[nodiscard]] std::vector<DeckPoint> ToDeck(std::span<const EastNorth> places) const;
  [[nodiscard]] LonLat ToLonLat(DeckPoint point) const;
  [[nodiscard]] std::vector<LonLat> ToLonLat(std::span<const DeckPoint> points) const;
  [[nodiscard]] DeckPoint FromLonLat(LonLat place) const;

 private:
  double latitude_deg_;
  double longitude_deg_;
  double metres_per_longitude_;
  double deck_cos_, deck_sin_;    // turning by minus the heading
  double frame_cos_, frame_sin_;  // and by the heading
};

// The room of a lounge as walks go round it: upright, also when a radial deck has turned the room off the deck's axes.
[[nodiscard]] DeckBox BoxOf(const StandLounge& lounge, const DeckAxes& axes);
// The boxes of a deck, in the order of the layout. `skip` leaves one boarding point out.
[[nodiscard]] DeckObstacles ObstaclesOf(const BoardingDeck& deck, const BoardingDeck::BoardingPoint* skip = nullptr);

// Whether the line a-b passes through the inside of a box or ring. Along an edge is allowed.
[[nodiscard]] bool Crosses(DeckPoint a, DeckPoint b, const DeckBox& box);
[[nodiscard]] bool Crosses(DeckPoint a, DeckPoint b, std::span<const DeckPoint> ring);
[[nodiscard]] bool InsideRing(DeckPoint point, std::span<const DeckPoint> ring);
[[nodiscard]] bool Blocked(DeckPoint point, std::span<const DeckBox> boxes, std::span<const DeckRing> rings = {});

// The shortest walk round the deck's boxes and, if given, the pieces of standing aircraft, both ends included.
// Throws std::invalid_argument, with the text the user is shown, when an end is off the deck or there is no way.
[[nodiscard]] std::vector<DeckPoint> ShortestWalk(DeckPoint start, DeckPoint end, const DeckObstacles& deck,
                                                  std::span<const DeckRing> rings = {});
// The same walk, or nothing when there is none.
[[nodiscard]] std::vector<DeckPoint> FindWalk(DeckPoint start, DeckPoint end, const DeckObstacles& deck,
                                              std::span<const DeckRing> rings = {});
// The two searches behind it. The first looks only at the neighbourhood of the two ends and answers nothing when it
// cannot be sure to have found the shortest walk; when it answers, it is the walk of the second.
[[nodiscard]] std::vector<DeckPoint> FindWalkNearby(DeckPoint start, DeckPoint end, const DeckObstacles& deck,
                                                    std::span<const DeckRing> rings);
[[nodiscard]] std::vector<DeckPoint> FindWalkOverDeck(DeckPoint start, DeckPoint end, const DeckObstacles& deck,
                                                      std::span<const DeckRing> rings);

// Metres walked from the first point to each point ...
[[nodiscard]] std::vector<double> WalkDistances(std::span<const DeckPoint> points);
// ... and the same to the millimetre.
[[nodiscard]] std::vector<double> WalkMarks(std::span<const DeckPoint> points);
// The place `at_m` metres along a walk with those marks.
[[nodiscard]] DeckPoint PointAlong(std::span<const DeckPoint> points, std::span<const double> marks_m, double at_m);

// How the edges of an aircraft's pieces are moved outward. By edge keeps the whole margin beside a long duct; by corner
// (away from the middle of the piece) keeps less there and is what walks to a door without a modelled stair were made with.
enum class RingGrowth { kByCorner, kByEdge };

// The aircraft's footprint on the deck, each piece grown by `margin_m`.
[[nodiscard]] std::vector<DeckRing> AircraftRings(const AircraftDoor& door, DeckPoint place, DeckPoint forward, DeckPoint right,
                                                  double margin_m, RingGrowth growth);
// The footprint of an aircraft standing somewhere on the deck, for people who walk past it.
[[nodiscard]] std::vector<DeckRing> ParkedRings(const DeckAxes& axes, const AircraftDoor& door, LonLat place, double heading_deg,
                                                double margin_m = kAircraftMarginM);

// `point` moved along `away` (a unit vector) until it and a body's half-width beyond it are clear of every box and
// ring: where a person stands to reach something on the aircraft or the cabinet.
[[nodiscard]] DeckPoint ClearOf(DeckPoint point, DeckPoint away, std::span<const DeckBox> boxes, std::span<const DeckRing> rings,
                                double limit_m = 4.0, double clearance_m = kCrewClearM);

// ---------------------------------------------------------------------------------------------- the ground crew
//
// Each stand with a lounge has three: the stair hand, who sets the aircraft's stair and sees people on and off; the
// marshaller; and the charging hand. They wait inside the lounge and walk out through its door. Every walk goes round
// the deck's rooms, shelters and cabinets and round the parked aircraft's own footprint. For the display only: no time
// in any schedule depends on a member of the crew.

inline constexpr double kCrewMps = 1.4;          // a member of the ground crew walks briskly
inline constexpr double kStairWaitBackM = 3.0;   // an arriving aircraft's stair hand waits this far short of the stair ...
inline constexpr double kStandClearM = 0.5;      // ... or just outside the stand's circle: the aircraft is taxiing in
inline constexpr double kStairOpenS = 1.2;       // the hatch is open this far into a schedule (passenger_boarding.js stairTimes)
inline constexpr double kStairUnfoldS = 1.6;     // and the stair takes this long to fold out, once the stair hand is beside it

enum class CrewRole { kStair, kMarshaller, kCharger };

struct CrewStation {
  DeckPoint spot;
  std::vector<DeckPoint> way;  // out of the lounge, to where the walk over the deck begins
  double bearing_deg{};
};

// Where a stand's member of the crew waits. Nothing for a stand without a lounge or a lounge without such places.
[[nodiscard]] std::optional<CrewStation> StationOf(const BoardingDeck& deck, std::string_view gate, CrewRole role);
// From there out of the door and round to `target`. Empty when there is no way.
[[nodiscard]] std::vector<DeckPoint> CrewWay(const CrewStation& station, DeckPoint target, const DeckObstacles& deck,
                                             std::span<const DeckRing> rings);

// ------------------------------------------------------------------------------------------------ the schedule

inline constexpr double kSpacingS = 2.0;      // between two people setting off
inline constexpr double kEnterS = 1.2;        // from the door to being aboard
// Passengers come up in the stand's lift ten minutes before their flight boards, a lift-load at a time, and stand in the
// queue by the door; after an arrival, every other one goes down in the lift and the rest by the stair. For the display
// only: no time in the schedule depends on it. It shows the gathering before the boarding starts (negative elapsed time).
inline constexpr double kGatherS = 600.0;     // the first lift-load arrives this long before the boarding schedule starts
inline constexpr double kGatherGapS = 45.0;   // and the next ones this far apart
inline constexpr int kLiftLoad = 3;
inline constexpr double kLiftCloseS = 4.0;    // in the car, the doors close and they are gone

// What happens inside the lounge.
struct LoungeWalk {
  struct Lift {
    LonLat inside;
    LonLat door;
  };
  struct Arrival {  // up in the lift and to a place in the queue
    std::vector<LonLat> path;
    std::vector<double> distances_m;
    double appear_s{};
  };

  std::vector<LonLat> path;  // in from the deck, round to the stair and down it out of sight
  std::vector<double> distances_m;
  std::vector<double> height_offsets_m;
  std::vector<LonLat> queue;  // one place per passenger
  double queue_bearing_deg{};
  double duration_s{};
  std::optional<Lift> lift;
  std::vector<LonLat> lift_path;  // getting off: every second passenger goes down in the lift
  std::vector<double> lift_distances_m;
  std::vector<Arrival> gather;  // boarding: one per passenger

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The stair hand's walk to beside the foot of the stair.
struct StairHandWalk {
  std::vector<LonLat> path;
  std::vector<double> distances_m;
  LonLat face;             // the door
  double wait_m{};         // getting off: they already stand here when the aircraft stops
  double at_post_s{};      // when they reach the stair, into the schedule
  double bearing_deg{};
  std::optional<double> hold_s;  // on the screen the getting off starts this much later, when the stair is down

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One passenger's way over the deck and through the cabin. The fields from `seat` on are there when the aircraft's
// cabin has its movement measured (SeatMotion).
struct PassengerRoute {
  struct Seat {
    std::string figure;
    LonLat at;
    double heading_deg{};
  };

  std::vector<LonLat> path;
  std::vector<double> distances_m;
  std::vector<double> path_height_offsets_m;  // above the deck
  double sill_distance_m{};
  double walk_s{};
  std::optional<Seat> seat;
  std::vector<double> times_s;
  double sill_s{};
  double foot_s{};
};

struct StairMotion {
  double heading_deg{};
  double run_m{};
  std::int64_t treads{};
  double seat_top_m{};
  double stair_open_s{};
};

// Who walks where and when, from the moment boarding or getting off starts. Never changed once a route has it: share it
// as std::shared_ptr<const BoardingSchedule>. ToRecord() is what the browser replays (passenger_boarding.js).
struct BoardingSchedule {
  std::string gate;
  std::string facility;
  std::optional<std::string> datum;  // the heights' reference, as the taxi leg names it
  int count{};
  bool alighting{};
  std::vector<LonLat> path;
  std::vector<double> distances_m;
  double walk_s{};
  double enter_s{kEnterS};
  std::vector<double> release_s;  // when each passenger sets off
  int door_side{1};               // 1: the aircraft's right
  double door_height_m{};
  std::optional<LoungeWalk> lounge;
  bool walk_visible{true};
  std::optional<StairHandWalk> crew;  // nothing when the stair hand finds no place or no way
  std::optional<double> exterior_limit_m;
  std::vector<PassengerRoute> passenger_routes;  // one per passenger, or none
  std::optional<double> door_clear_s;
  std::optional<double> walk_height_m;
  std::optional<double> walk_width_m;
  std::optional<StairMotion> boarding_motion;
  double duration_s{};
  // Set on a copy by the day when an aircraft came to stand where nobody can walk to its door: the plan's times stay,
  // nobody is drawn.
  bool nobody_shown{false};

  // How many people are aboard. Each seat changes hands when its own approach ends or its passenger departs.
  [[nodiscard]] int Aboard(double elapsed_s) const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The same by the record of a schedule, for who has nothing else of it. Records of a boarding do not all say that they are
// one: the caller does.
[[nodiscard]] int PeopleAboard(const foundation::records::Json& schedule, double elapsed_s, bool alighting);

// The end of the taxi path at the stand, in the direction of travel: the first two points of a departure, the last two
// of an arrival. The aircraft faces along it unless its heading is given.
struct StandTaxi {
  LonLat from;
  LonLat to;
  std::optional<std::string> datum;
};

struct BoardingRequest {
  std::string_view gate;
  int count{};
  bool alighting{};
  StandTaxi taxi;
  std::optional<LonLat> stand_position;  // where the aircraft really stands; without it the middle of the stand
  std::optional<double> parked_heading_deg;
};

// The layout has a boarding point for a stand it does not have.
class UnknownStand : public std::invalid_argument {
 public:
  using std::invalid_argument::invalid_argument;
};

// Nothing for no passengers and for a stand without a boarding point. Throws std::invalid_argument, with the text the
// user is shown, when nobody can walk to the aircraft.
//
// A departure waits for its passengers: move its leg by TaxiDelay.
[[nodiscard]] std::optional<BoardingSchedule> PrepareBoarding(const BoardingDeck& deck, const AircraftDoor& door,
                                                              const BoardingRequest& request);

// How much later a taxi that was to begin `begins_s` into its leg begins, for boarding to be over. Add it to every time of
// the leg; its duration becomes round(duration + delay, 1).
[[nodiscard]] double TaxiDelay(const BoardingSchedule& boarding, double begins_s);

// A stand's next boarding party coming up in the lounge's lift and standing in its queue, before their flight's boarding
// schedule exists (that is made when the aircraft is dispatched). Read at negative elapsed times only, as the boarding
// schedule's own lounge would be; from 0 on the boarding schedule takes over at the same places.
struct GatheringParty {
  std::string gate;
  std::string facility;
  int count{};
  LonLat door;
  LoungeWalk lounge;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] std::optional<GatheringParty> GatherParty(const BoardingDeck& deck, std::string_view gate, int count);

}  // namespace aerodt::models
