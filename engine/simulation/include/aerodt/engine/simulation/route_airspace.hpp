#pragma once

// Time reservations for shared pads, bidirectional corridors and crossings of a drawn network, and the plan of one flight
// through them.
//
//   StudyAirspace air(network, graph, traffic);
//   const StudyPlan plan = air.Plan({.path = &path, .cruise_mps = 66.9, .out = out, .in = in, ...});
//   const auto bookings = air.Commit(plan);
//   air.Undo(bookings);                        // exactly as it was before
//
// A flight is a point that flies each link at one speed. Everything it needs is a claim on a calendar at an offset from its
// lift-off; it leaves at the first moment at which all of them are free.

#include <array>
#include <compare>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <limits>
#include <optional>
#include <span>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/models/route_design.hpp"

namespace aerodt::engine::simulation {

struct StudyTraffic;  // route_traffic.hpp
struct TimedTaxi;     // route_surface.hpp

// What a flight waits for, in the order of the names.
enum class WaitReason : std::uint8_t {
  kAircraftTurnaround,
  kArrivalFato,
  kCorridor,
  kDepartureFato,
  kGroundTaxi,
  kStand,
};
inline constexpr std::array kWaitReasons{WaitReason::kAircraftTurnaround, WaitReason::kArrivalFato, WaitReason::kCorridor,
                                         WaitReason::kDepartureFato,      WaitReason::kGroundTaxi,  WaitReason::kStand};
[[nodiscard]] std::string_view NameOf(WaitReason reason);
[[nodiscard]] std::optional<WaitReason> WaitReasonNamed(std::string_view name);

class WaitReasons {
 public:
  void Add(WaitReason reason) { bits_ |= 1u << static_cast<unsigned>(reason); }
  [[nodiscard]] bool Contains(WaitReason reason) const { return (bits_ >> static_cast<unsigned>(reason) & 1u) != 0; }

 private:
  unsigned bits_{};
};

// ----------------------------------------------------------------------------------------------------------- the calendar

struct Reservation {
  double enter_s{};
  double leave_s{};
  int direction{};     // 1 and -1 along a link, 0 for what takes one flight at a time
  double headway_s{};  // kept free around it

  friend auto operator<=>(const Reservation&, const Reservation&) = default;
};

class ReservationCalendar {
 public:
  // The first moment from `at_s` at which it is free for this long.
  [[nodiscard]] double Earliest(double at_s, double duration_s, int direction = 0, double gap_s = 0.0) const;
  Reservation Add(double at_s, double duration_s, int direction, double gap_s);
  void Remove(const Reservation& reservation);  // throws std::out_of_range for one it does not hold
  // How long it is in use between two moments; what overlaps counts once.
  [[nodiscard]] double BusyS(double start_s, double end_s) const;

  [[nodiscard]] const std::vector<Reservation>& Runs() const { return runs_; }
  [[nodiscard]] double LongestSpanS() const { return longest_span_s_; }

 private:
  std::vector<Reservation> runs_;  // in ascending order
  double longest_span_s_{0.0};     // never shrinks: it only says how far back a search has to begin
};

// The use of a calendar, as an offset from the moment a flight lifts off.
struct ReservationClaim {
  ReservationCalendar* calendar{};
  double offset_s{};
  double duration_s{};
  int direction{};
  double gap_s{};
  WaitReason reason{WaitReason::kCorridor};
};

// The first start from `start_s` at which every claim fits. Adds what had to be waited for.
[[nodiscard]] double SettleClaims(double start_s, std::span<const ReservationClaim> claims, WaitReasons& reasons);

struct Booking {
  ReservationCalendar* calendar{};
  Reservation reservation;
};

// --------------------------------------------------------------------------------------------------------- the crossings

// The part of a link another one takes, as fractions of its length.
struct LinkStretch {
  double begin{};
  double end{};
};
struct LinkCrossing {
  LinkStretch first;
  LinkStretch second;
};
// Where the links a-b and c-d meet on the map, overlap included.
[[nodiscard]] std::optional<LinkCrossing> CrossingOf(const models::StudyPlace& a, const models::StudyPlace& b,
                                                     const models::StudyPlace& c, const models::StudyPlace& d);

// ---------------------------------------------------------------------------------------------------------- the airspace

// One flight that asks for a plan.
struct StudyPlanRequest {
  const models::RoutePath* path{};  // has to outlive the airspace: what it claims is worked out once
  double cruise_mps{};              // always the same for one path: each cruise speed has route tables of its own
  double requested_s{};
  double aircraft_ready_s{};
  bool aircraft_has_flown{};
  double stand_free_s{};  // at the destination
  int layer{};
  const TimedTaxi& out;
  const TimedTaxi& in;
  bool single_pad{};  // at the origin: nobody else uses it while the flight taxies
};

struct StudyPlan {
  const models::RoutePath* path{};
  const TimedTaxi* out{};
  const TimedTaxi* in{};
  double lift_off_s{};
  double touchdown_s{};
  double hold_s{};
  double taxi_out_s{};
  double stand_release_s{};
  double at_stand_s{};
  double departure_delay_s{};
  double arrival_delay_s{};
  int layer{};
  std::vector<double> times_s;  // at the ends of the path, the hold not counted before the last
  WaitReasons reasons;
  std::vector<ReservationClaim> bookings;  // offsets are moments of the day here
};

// One thread at a time. The network, the graph and the traffic have to outlive it.
class StudyAirspace {
 public:
  StudyAirspace(const models::StudyNetwork& network, const models::RouteGraph& graph, const StudyTraffic& traffic);
  StudyAirspace(const StudyAirspace&) = delete;
  StudyAirspace& operator=(const StudyAirspace&) = delete;

  [[nodiscard]] StudyPlan Plan(const StudyPlanRequest& request);
  static std::vector<Booking> Commit(const StudyPlan& plan);
  static void Undo(std::span<const Booking> bookings);

  // Of an end that is a pad.
  [[nodiscard]] const ReservationCalendar& Pad(std::size_t end) const { return calendars_[pads_[end]]; }
  [[nodiscard]] const ReservationCalendar& Lane(std::size_t link, int layer) const { return calendars_[LaneOf(link, layer)]; }

 private:
  struct Crossing {
    ReservationCalendar* calendar;
    LinkStretch stretch;
  };
  // The claims of one path, cruise speed and layer, from the moment of the lift-off.
  struct Profile {
    double cruise_mps{};
    std::vector<ReservationClaim> early;           // on time in any case
    std::vector<ReservationClaim> last;            // after a hold
    std::vector<double> times_s;
    std::vector<ReservationCalendar*> hold_points;  // what a flight that holds is in the way of
  };
  static constexpr std::size_t kNone = std::numeric_limits<std::size_t>::max();

  void FindCrossings(const models::StudyNetwork& network);
  [[nodiscard]] std::size_t LaneOf(std::size_t link, int layer) const {
    return lanes_ + link * static_cast<std::size_t>(layers_) + static_cast<std::size_t>(layer);
  }
  [[nodiscard]] std::vector<Crossing>& CrossingsOf(std::size_t link, int layer) {
    return crossings_[link * static_cast<std::size_t>(layers_) + static_cast<std::size_t>(layer)];
  }
  [[nodiscard]] const Profile& ProfileOf(const models::RoutePath& path, double cruise_mps, int layer);

  const models::RouteGraph& graph_;
  const StudyTraffic& traffic_;
  int layers_;
  std::deque<ReservationCalendar> calendars_;  // stay where they are: claims point at them
  std::vector<std::size_t> pads_;              // the calendar of each end that is a pad
  std::vector<std::size_t> fixes_;             // the calendar of the place each end lies at
  std::size_t lanes_{};                        // the first of the links
  std::vector<std::size_t> link_starts_;       // the end each link was drawn from
  std::vector<std::vector<Crossing>> crossings_;
  std::unordered_map<const models::RoutePath*, std::vector<std::optional<Profile>>> profiles_;  // by layer
  std::vector<ReservationClaim> early_, last_, protected_;                                      // of the plan being made
};

}  // namespace aerodt::engine::simulation
