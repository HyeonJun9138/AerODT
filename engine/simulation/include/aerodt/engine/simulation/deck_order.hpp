#pragma once

// Who uses the air over a deck next.
//
// The pads of a vertiport lie so close together that a take-off and a landing beside each other come too close. An aircraft asks
// for its turn when nothing else keeps it any longer: a departure on its pad, an arrival at the edge of the deck. For all who ask
// at one port, and those who will within some minutes, one order is planned (deck_plan.hpp). Whoever has had its turn is not
// stopped any more, so a wait ends with the movements that are under way.

#include <cstdint>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/simulation/deck_load.hpp"
#include "aerodt/engine/simulation/flown_way.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::engine::simulation {

enum class DeckStanding : std::uint8_t {
  kAsks,      // for its turn, as this one does
  kInTheWay,  // an arrival that comes to its bay, or stands there: it goes on when its pad is free, not when somebody asks it to
  kOnTheWay,  // somebody it would meet farther on
  kOnThePad,  // a departure that stands on the pad this arrival needs
  kUnderWay,  // it has had its turn
};

// What an arrival does that flies straight to its bay when somebody comes near.
enum class OnTheWayToBay : std::uint8_t {
  kGoesOn,
  kWaits,       // until the other one has gone by
  kGoesAround,  // somebody who stands there
  kMovesOver,   // to a place beside: another one comes past where it would stand as well as where it goes on
};

// What an aircraft does that is told to give way.
enum class GivingWay : std::uint8_t {
  kStops,
  kPasses,  // along its route it comes past everybody
  kGoesOn,  // it does not, but where it would stop somebody comes past sooner
};

// Somebody this aircraft would come too close to, if it went now.
struct DeckNeighbour {
  std::string flight_id;
  std::string aircraft_id;
  PadOperation operation{PadOperation::kArrival};
  DeckStanding standing{DeckStanding::kAsks};

  friend bool operator==(const DeckNeighbour&, const DeckNeighbour&) = default;
};

using WayPtr = decltype(contracts::WayAhead::route);

class DeckOrder {
 public:
  // What was planned for one port a moment ago.
  struct Port {
    double looked_s{-1.0e9};
    std::vector<std::string> order;                                     // of the flights in the plan
    std::unordered_map<std::string, std::vector<DeckNeighbour>> keeps;  // whom each that asks waits for; nobody: it is its turn
    // As they were in the plans so far, for those who still stand at their gates.
    DeckSpacing spacing;
    double lands_in_s{200.0};  // from its turn to the touchdown
  };

  void Reset() {
    requests_.clear();
    leaves_.clear();
    goes_first_until_s_.clear();
    stops_.clear();
    ports_.clear();
    ahead_.clear();
    origin_.reset();
  }
  // To be asked in every step as long as the aircraft waits. `way`: the one it takes when its turn comes at once.
  void Ask(const std::string& flight_id, double now_s, WayPtr way);
  // It has had its turn, or gives it up: the plans are of no use any more.
  void Finish(const std::string& flight_id);
  // The same for a take-off, which is still on its pad for a moment.
  void Leave(const std::string& flight_id, double now_s);
  [[nodiscard]] bool Asks(const std::string& flight_id, double now_s) const;    // now, not some time ago
  [[nodiscard]] bool Leaves(const std::string& flight_id, double now_s) const;  // it has had its turn a moment ago
  [[nodiscard]] double WaitedFor(const std::string& flight_id, double now_s) const;
  [[nodiscard]] WayPtr WayOf(const std::string& flight_id) const;
  // Whether it has waited for long, and only for arrivals on their way to a bay: these stand back from its way now.
  [[nodiscard]] bool Claims(const std::string& flight_id, double now_s) const;
  void Claim(const std::string& flight_id, double now_s, double patience_s);
  // To end a circular wait: until then it goes before the others, as far as its way is free.
  void LetGoFirst(const std::string& flight_id, double until_s) { goes_first_until_s_[flight_id] = until_s; }
  [[nodiscard]] bool GoesFirst(const std::string& flight_id, double now_s) const;
  [[nodiscard]] Port& PortOf(const std::string& vertiport) { return ports_[vertiport]; }

  // Where an arrival stands back from somebody it would meet on the way to its bay, and when that was looked at.
  struct Stop {
    double looked_s{-1.0e9};
    std::optional<foundation::geodesy::Geodetic> at;  // nothing: it may go on
    bool moves_over{};                                // that place lies beside its way
    bool to_bay{};                                    // it leaves the way of the other straight to its bay
    std::string traffic_id;
    // What it does about somebody it sees ahead.
    double gave_way_s{-1.0e9};
    GivingWay way{GivingWay::kPasses};
    double chose_s{-1.0e9};
    std::optional<foundation::geodesy::Geodetic> beside;  // where it stands on its way for that; nothing: it goes to its bay
    double aside_looked_s{-1.0e9};
    bool goes_aside{};        // straight to its bay
    bool goes_on_from_bay{};  // it has been told so
    bool past_bay{};          // it was let past its bay, and none is on its route
    std::string lets_go;      // the departure that was given its turn because this one can stop for it, or move over
    double lets_go_s{-1.0e9};
    std::string stood_back_for;  // the take-off it has stood back for on its way: it does so once
    double to_bay_looked_s{-1.0e9};
    OnTheWayToBay to_bay_now{OnTheWayToBay::kGoesOn};
    std::string waits_for;  // the aircraft it lets pass on that way
    std::optional<foundation::geodesy::Geodetic> moves_to;
    double paced_s{-1.0e9};
    double pace{1.0};        // of its speed, to come behind somebody farther on
    double loses_s{};        // by that
    double loses_until_s{};  // and from when on
    std::string comes_past;  // the aircraft it passes on the right side of its corridor
    double comes_past_s{-1.0e9};
    double comes_past_until_s{-1.0e9};  // when they are past each other
    double sought_s{-1.0e9};  // at its stand: another pad at its destination
    double lane_looked_s{-1.0e9};
    double lane_slow_s{-1.0e9};  // since when it is slow there
    std::optional<foundation::geodesy::Geodetic> at_lane;  // where it stands while those on the other lane come past
    double near_looked_s{-1.0e9};
    std::optional<foundation::geodesy::Geodetic> steps_aside;  // out of the way of somebody who is about to come past too near
    double steps_aside_s{-1.0e9};
    double makes_room_until_s{-1.0e9};  // it stays there for somebody who waits for it
    double over_looked_s{-1.0e9};  // whether it moves over for one that cannot get out of the way
  };
  Stop& StopOf(const std::string& flight_id) { return stops_[flight_id]; }

  // How a flight goes on, as it was forecast a moment ago.
  enum class Goal : std::uint8_t { kPad, kBay, kAside, kNowhere };
  struct Ahead {
    double looked_s{-1.0e9};
    WayPtr route;
    Goal goal{};
    FlownWayPtr way;
  };
  Ahead& AheadOf(const std::string& flight_id) { return ahead_[flight_id]; }
  // How it moves, as anybody sees it, and where that leads it in the next seconds.
  struct Motion {
    double looked_s{-1.0e9};
    double course_deg{};
    double speed_mps{};
    double turns_dps{};  // to the right
    double brakes_mps2{};
    double asks_mps{};  // the speed its pilot asks for: it follows some seconds later
    double tilt_deg{};  // of its nacelles, 0 is up
    bool goes_over{};   // they come up
    double up_since_s{1.0e9};
    double right_m{};  // of the middle of its corridor, as its pilot moves over
    FlownWayPtr way;
  };
  Motion& MotionOf(const std::string& flight_id) { return motions_[flight_id]; }
  // From where all ways are seen: the first place anybody asks about.
  const foundation::geodesy::Geodetic& Origin(const foundation::geodesy::Geodetic& place) {
    return origin_ ? *origin_ : origin_.emplace(place);
  }

 private:
  struct Request {
    double first_s{};
    double last_s{};
    double claimed_s{-1.0e9};
    WayPtr way;
  };
  std::unordered_map<std::string, Request> requests_;
  std::unordered_map<std::string, double> leaves_;
  std::unordered_map<std::string, double> goes_first_until_s_;
  std::unordered_map<std::string, Stop> stops_;
  std::unordered_map<std::string, Port> ports_;
  std::unordered_map<std::string, Ahead> ahead_;
  std::unordered_map<std::string, Motion> motions_;
  std::optional<foundation::geodesy::Geodetic> origin_;
};

}  // namespace aerodt::engine::simulation
