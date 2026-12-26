#pragma once

// Where each stand's ground crew are and what they are about to do (display only).
//
// 2026-11-25, user: "계단 설치 요원 없음, 충전 요원 -> 비행기 뚫고 들어감, 사람들이 갑자기 생겨남, 뭔가 시설 내부 외부에
// 대기하고있다가 걸어가서 하게끔". Every stand with a lounge has three people: the stair hand, the marshaller and the
// charging hand. When nothing is happening they stand in the lounge (`crew_m` in the layout), visible through its glass;
// they walk out of its door when there is something to do and back in afterwards. Every walk goes round the deck's rooms,
// shelters and cabinets and round any aircraft standing on the deck (CrewWay of passenger_boarding.hpp), and nobody stands
// inside an aircraft: the charging hand plugs in from beside the port, not from inside the hull.
//
// The answer is a timeline per person, not a position: segments with day times, so the display can draw them walking
// between its requests (one request is twelve seconds of the day at 8x) and knows what comes next. Nothing here decides
// anything: the energy model says when the cable is connected, the ground controller when an aircraft moves, and the
// boarding schedules when people get on and off; this only says where a person would be while that happens.

#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/simulation_uam_energy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/deck_ground.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::solutions::aam::mission {

using models::LonLat;

inline constexpr double kCableMps = 1.0;         // walking with the cable in hand
inline constexpr double kPlugS = 6.0;            // plugging in, or unplugging
inline constexpr double kMarshalRangeM = 60.0;   // the marshaller signals an aircraft this close
inline constexpr double kCrewKeepS = 30.0;       // a finished job is still sent this long: longer than an answer takes at 8x (12 s)

// ------------------------------------------------------------------------------------------ the marshaller's place

[[nodiscard]] double SegmentDistance(const models::EastNorth& p, const models::EastNorth& a, const models::EastNorth& b);

// Deterministic deck-local post outside swept taxi, stand and pad envelopes; nothing when the deck has no such place.
[[nodiscard]] std::optional<models::EastNorth> MarshallerPost(const models::DeckGround& ground, const models::BoardingDeck& deck,
                                                              const models::DeckPlace& gate, double aircraft_radius_m);

// ------------------------------------------------------------------------------------------- the day, as they see it

// A vertiport's deck. One object per layout is enough for a day.
struct CrewDeck {
  std::string vertiport_id;
  std::uintptr_t layout_id{};  // another layout has another one: walks between two places of the deck are not carried over
  std::shared_ptr<const models::BoardingDeck> boarding;
  std::shared_ptr<const models::DeckGround> ground;
};
using CrewDeckPtr = std::shared_ptr<const CrewDeck>;

// The stair hand's part of a boarding schedule.
struct StairPlan {
  std::vector<LonLat> path;  // from the lounge to beside the stair; none when nobody can walk there
  std::vector<double> marks_m;
  LonLat face;
  double walk_mps{models::kCrewMps};
  bool alighting{};
  double wait_m{};  // the next two of a schedule of people getting off
  double hold_s{};
  double duration_s{};
  double last_release_s{};
  double last_sill_m{};                // how far the last passenger walks to the door
  double passengers_mps{models::kWalkMps};
  std::optional<double> door_clear_s;  // where the movement up the stair is measured

  // By the record of BoardingSchedule::ToRecord, or one of an earlier day.
  [[nodiscard]] static StairPlan FromRecord(const foundation::records::Json& schedule);
};

struct CrewAircraft {
  struct Flight {
    std::optional<std::string> flight_id;
    std::string origin;
    std::string destination;
    std::optional<std::string> arrival_stand;
  };
  struct Unloading {
    double from_s{};
    double duration_s{};
    std::optional<StairPlan> stair;
  };

  std::string aircraft_id;
  std::string asset_id;
  std::string phase;
  std::optional<std::string> vertiport;
  std::optional<std::string> stand;
  std::optional<Flight> flight;
  std::optional<std::string> cleared_stand;
  bool airborne{};
  LonLat place;
  double heading_deg{};
  double speed_mps{};
  double elapsed_s{};  // in its phase
  bool waits_on_ground{};
  bool has_passengers{};
  std::optional<StairPlan> boarding;  // of its route
  std::optional<StairPlan> alighting;
  std::optional<Unloading> unloading;
  std::optional<double> parked_at_s;
  engine::simulation::ChargeState charge_state{};
  double connect_delay_s{};
};

// The day the crew work in. Whoever owns the day answers these questions out of it, while the day stands still.
class CrewDay {
 public:
  CrewDay() = default;
  CrewDay(const CrewDay&) = delete;
  CrewDay& operator=(const CrewDay&) = delete;
  virtual ~CrewDay() = default;

  // In the order of the fleet, the same objects while the question lasts.
  [[nodiscard]] virtual const std::vector<CrewAircraft>& Fleet() = 0;
  // The vertiports and the ids of their layouts.
  [[nodiscard]] virtual std::vector<std::pair<std::string, std::uintptr_t>> Decks() = 0;
  // Null for a vertiport without a layout.
  [[nodiscard]] virtual CrewDeckPtr DeckAt(const std::string& vertiport_id) = 0;
  [[nodiscard]] virtual double DeckHeightM(const std::string& vertiport_id) = 0;
  [[nodiscard]] virtual double GroundRadiusM(const CrewAircraft& aircraft) = 0;
  [[nodiscard]] virtual const models::AircraftDoor& DoorOf(const std::string& asset_id) = 0;
  // `charging_port.worker_forward_m` of the asset: how far ahead of the port its hand stands.
  [[nodiscard]] virtual double WorkerForwardM(const std::string& asset_id) = 0;
  // The socket the aircraft is, or would be, plugged into. Nothing when it has no usable charger.
  [[nodiscard]] virtual std::optional<engine::simulation::ChargingConnection> ConnectionOf(const CrewAircraft& aircraft) = 0;
};

// Every aircraft standing still on a deck, as rings in its axes and a key that changes when one moves.
struct StandingAircraft {
  // Id, longitude, latitude and heading, rounded.
  using Key = std::vector<std::tuple<std::string, double, double, double>>;
  std::vector<models::DeckRing> rings;
  Key key;
};
[[nodiscard]] StandingAircraft StandingOn(CrewDay& day, const CrewDeck& deck);

// ------------------------------------------------------------------------------------------------------- the answer

// A walk along a path, or standing at one point of it.
struct CrewSegment {
  std::string_view action;  // out, walk, plug, back, return, unplug, stow, home, stair, assist, ready, signal, idle
  double t0_s{};
  std::optional<double> t1_s;  // nothing: until further notice
  std::vector<LonLat> path;
  std::vector<double> marks_m;
  std::optional<bool> cable;          // of a walk
  std::optional<double> heading_deg;  // of standing

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct CrewRow {
  std::string_view role;  // stair, marshaller, charger
  std::string vertiport_id;
  std::string stand;
  LonLat spot;  // in the lounge
  double heading_deg{};
  double deck_m{};
  std::vector<CrewSegment> segments;
  std::string aircraft_id;
  std::optional<std::string> flight_id;
  struct Charging {
    LonLat cabinet;
    LonLat port;
    engine::simulation::ChargingConnection connection;
    engine::simulation::ChargeState state{};
  };
  std::optional<Charging> charging;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Where a stand's crew wait: the stair hand's place, the step to the next one's (marshaller, then charging hand) and the
// way they face.
struct CrewStand {
  LonLat first;
  LonLat step;
  double bearing_deg{};
};
struct CrewStands {
  double deck_m{};
  foundation::records::OrderedMap<std::string, CrewStand> stands;
};
using CrewStations = foundation::records::OrderedMap<std::string, CrewStands>;  // by vertiport
[[nodiscard]] foundation::records::Json ToRecord(const CrewStations& stations);

// ------------------------------------------------------------------------------------------------------- the keeper

// Keeps, per stand and role, the segments last worked out, so that a job that has just ended still ends with its walk back
// in, and a day moved backwards forgets them. Its answers depend on when it was asked before: one keeper per day.
class GroundCrew {
 public:
  // The crew who have something to do (or are just walking back in); everybody else is in their place.
  [[nodiscard]] std::vector<CrewRow> Rows(CrewDay& day, double now_s);
  // Where every stand's crew wait, compactly (sent with every answer; the display stands anybody without a job there).
  // Worked out again when a layout is another one.
  [[nodiscard]] const CrewStations& Stations(CrewDay& day);

 private:
  using Path = std::shared_ptr<const std::vector<LonLat>>;  // empty when there is no way
  using Standing = std::shared_ptr<const StandingAircraft>;
  using StandKey = std::tuple<std::string, std::string, std::string_view>;  // vertiport, stand, role
  using Parking = std::pair<std::string, double>;                            // aircraft, since

  // What it takes to unplug, also after the aircraft has gone.
  struct Plug {
    CrewDeckPtr deck;
    std::string stand;
    LonLat plug_at;
    models::DeckPoint cabinet;
    models::DeckPoint plug;
    double face_port_deg{};
    Standing standing;
  };
  struct Charge {
    Parking parking;
    double eligible_s{};
    CrewRow::Charging shown;
    bool plugged{};
    Plug plug;
  };
  struct Job {
    std::vector<CrewSegment> segments;
    std::string aircraft_id;
    std::optional<std::string> flight_id;
    Standing standing;  // what the walk back in goes round; null: nothing
    std::optional<Charge> charge;
    double seen_s{};
    Path home;
    std::optional<std::vector<CrewSegment>> finished;
  };
  using Jobs = std::map<StandKey, Job>;

  [[nodiscard]] double StartOf(const CrewAircraft& aircraft, double now_s);
  [[nodiscard]] Path Way(const CrewDeck& deck, const std::string& stand, models::CrewRole role, const models::DeckPoint& target,
                         const StandingAircraft* standing, bool reverse = false);
  [[nodiscard]] Path Walk(const CrewDeck& deck, const models::DeckPoint& start, const models::DeckPoint& end,
                          const StandingAircraft& standing);
  [[nodiscard]] std::optional<Job> Marshal(CrewDay& day, const CrewAircraft& aircraft, const CrewDeck& deck, const std::string& stand,
                                           double now_s, const Standing& standing);
  [[nodiscard]] std::optional<Job> ChargeJob(CrewDay& day, const CrewAircraft& aircraft, const CrewDeckPtr& deck, double now_s,
                                             const Standing& standing, const Job* held);
  [[nodiscard]] std::vector<CrewSegment> Unplug(const Plug& plug, double from_s);
  [[nodiscard]] Jobs JobsOf(CrewDay& day, double now_s);
  [[nodiscard]] std::vector<CrewSegment> Finish(const Job& held);

  using WayKey = std::tuple<std::string, std::string, models::CrewRole, double, double, StandingAircraft::Key, bool>;
  using WalkKey = std::tuple<std::uintptr_t, double, double, double, double, StandingAircraft::Key>;

  Jobs memory_;
  std::map<Parking, double> completed_;  // the first day time it was seen charged
  // The day time at which a phase of an aircraft was first seen to begin.
  std::map<std::tuple<std::string, std::string, std::optional<std::string>>, double> starts_;
  std::optional<double> clock_s_;
  // Ends are rounded in the keys: the walk found first serves for ends a few millimetres off it, and does not flicker.
  std::map<WayKey, Path> ways_;
  std::map<WalkKey, Path> walks_;
  std::optional<std::vector<std::pair<std::string, std::uintptr_t>>> stations_of_;
  CrewStations stations_;
};

}  // namespace aerodt::solutions::aam::mission
