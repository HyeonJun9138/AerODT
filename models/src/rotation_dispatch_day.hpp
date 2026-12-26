#pragma once

// One day of the timetable search under one ranking. Only for rotation_dispatch*.cpp.

#include <compare>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/models/rotation_dispatch.hpp"

namespace aerodt::models::dispatch {

inline constexpr double kNever = std::numeric_limits<double>::infinity();
inline constexpr double kSocTolerancePct = 1e-7;

// ------------------------------------------------------------------------------------------------- what both rankings share

// Decks and stands are numbered in the order of their names: whoever sorts by number sorts by name.
struct DeckOfDay {
  std::string vertiport;
  std::string name;
  bool open{};  // the request lists its stands
  std::vector<std::string> stands;
  std::vector<bool> powered;  // by stand
  bool has_charger{};
};

// A leg as one cabin flies it.
struct CabinLeg {
  const RotationLeg* leg{};
  std::vector<const PricedOption*> options;
  std::vector<std::vector<LoadedCost>> costs;  // by option and number of passengers
  std::vector<double> needed_pct;              // by number of passengers, with the cheapest option
};

// One static cost per native family, cabin and path, shared across rankings.
struct Variant {
  FlownCabin cabin;
  std::vector<CabinLeg> legs;  // by pair of decks; without options where there is no route
};

struct RequestedLeg {
  std::size_t from{};
  std::size_t to{};
  std::int64_t passengers{};
};

struct PassengerRelease {
  std::int64_t at_s{};
  std::size_t from{};
  std::size_t to{};
  std::int64_t passengers{};
  auto operator<=>(const PassengerRelease&) const = default;
};

struct HourPlan {
  std::int64_t clock_hour{};
  std::int64_t begin_s{};
  std::int64_t end_s{};
  std::vector<RequestedLeg> requested;             // in the order of the demand: its origins, then their destinations
  std::vector<PassengerRelease> releases;          // with DemandRelease::kSpread
  std::optional<std::int64_t> passengers_allowed;  // more than before

  [[nodiscard]] std::int64_t ServiceHour() const { return begin_s / 3600; }
};

struct DayPlan {
  DayPlan(const LegNetwork& over, const DispatchRequest& asked) : network(over), request(asked) {}

  const LegNetwork& network;
  const DispatchRequest& request;
  std::shared_ptr<const FleetCatalog> catalog;  // null when nobody chose an airframe
  std::int64_t start_s{};
  std::int64_t end_s{};
  std::vector<HourPlan> hours;
  std::vector<DeckOfDay> decks;
  std::vector<Variant> variants;
  std::vector<std::size_t> variant_of;  // by aircraft of the request
  std::vector<double> shortest_s;       // by pair of decks, from off-block to in-block; kNever without a route

  [[nodiscard]] std::size_t PairOf(std::size_t from, std::size_t to) const { return from * decks.size() + to; }
};

// ------------------------------------------------------------------------------------------------- one ranking

enum class Ranking { kShortest, kDemand };
[[nodiscard]] constexpr std::string_view TextOf(Ranking ranking) {
  return ranking == Ranking::kShortest ? "shortest" : "demand";
}

// Why people were not carried. In the order of the texts, so that the reasons of a leg come sorted.
enum class Reason : std::uint8_t {
  kDoesNotFit,
  kLastFreeStand,
  kNoArrivalStand,
  kTooLargeForDeck,
  kNoWay,
  kTargetReached,
  kClosing,
  kNoCommonStart,
  kResourcesBusy,
  kNoCharger,
  kLowBattery,
};

class Day {
 public:
  Day(const DayPlan& plan, Ranking ranking);
  Day(const Day&) = delete;  // its tails point into it
  Day& operator=(const Day&) = delete;

  void Fill(const HourPlan& hour);
  // Takes the day out.
  [[nodiscard]] Timetable Finish();

 private:
  // What a tail can carry from where it stands once its battery is as full as it will be: the same for all that share it.
  struct Offers {
    // By destination. Nobody at all may be able to go there (0); -1: not on offer.
    std::vector<std::int64_t> most_passengers;
    std::vector<const std::vector<double>*> needed_pct;
    // Of the people waiting in this wave: what it takes to bring as many as possible there. kNever: nobody.
    std::int64_t wave_s{-1};
    std::vector<double> wave_needs_pct;
    std::vector<bool> asked;
    bool any_asked{};
    double lowest_needs_pct{kNever};
  };

  // An airframe somebody chose, and the decks it may use.
  struct Airframe {
    std::string asset_id;
    std::optional<std::vector<bool>> reach;  // by deck; nothing when nobody checks
  };

  struct Tail {
    const std::string* identifier{};
    std::size_t name{};  // of the identifiers: two tails of one name share what the day keeps by name
    const Variant* variant{};
    bool on_carrier{};
    std::size_t deck{};
    std::size_t stand{};
    double available_s{};
    std::int64_t flights{};
    double soc_pct{};  // at the end of the last flight
    double charging_since_s{kNever};
    Offers* offers{};
    double wave_soc_pct{};  // now, with the tolerance

    [[nodiscard]] std::int64_t Seats() const { return variant->cabin.seats; }
    [[nodiscard]] const EnergyProfile& Pack() const { return *variant->cabin.pack; }
  };

  struct Booking {
    Tail* tail{};
    std::size_t destination{};
    std::size_t stand{};
    std::size_t option{};
    StandToStand flight;
    std::vector<Slot> slots;  // as booked
    std::int64_t start_s{};
    double touchdown_s{};
    double ready_s{};  // for the next flight
    double soc_pct{};
    double kwh{};
    std::int64_t passengers{};
  };
  using Bookings = std::vector<Booking>;  // empty: it did not work out

  // The people waiting, by pair of decks. "Nobody any more" and "nobody asked" are not the same.
  class WaitingPeople {
   public:
    void Reset(std::size_t decks) {
      decks_ = decks;
      count_.assign(decks * decks, kNotAsked);
      legs_from_.assign(decks, 0);
    }
    void Add(std::size_t from, std::size_t to, std::int64_t passengers) {
      std::int64_t& count = count_[from * decks_ + to];
      if (count == kNotAsked) {
        count = 0;
        ++legs_from_[from];
      }
      count += passengers;
    }
    void Take(std::size_t from, std::size_t to, std::int64_t passengers) {
      std::int64_t& count = count_[from * decks_ + to];
      count -= passengers;
      if (count != 0) return;
      count = kNotAsked;
      --legs_from_[from];
    }
    [[nodiscard]] bool Asked(std::size_t from, std::size_t to) const { return count_[from * decks_ + to] != kNotAsked; }
    [[nodiscard]] bool AnyFrom(std::size_t from) const { return legs_from_[from] > 0; }
    [[nodiscard]] std::int64_t Count(std::size_t from, std::size_t to) const { return count_[from * decks_ + to]; }

   private:
    static constexpr std::int64_t kNotAsked = -1;
    std::size_t decks_{};
    std::vector<std::int64_t> count_;
    std::vector<std::size_t> legs_from_;
  };

  // The people of an hour who came together, by pair of decks.
  struct Lot {
    std::int64_t at_s;
    std::int64_t passengers;
  };

  // The free stands of a deck and since when.
  class FreeStands {
   public:
    void Add(std::size_t stand, std::int64_t since_s) {
      if (stand >= since_s_.size()) since_s_.resize(stand + 1, kTaken);
      if (since_s_[stand] == kTaken) ++count_;
      since_s_[stand] = since_s;
    }
    void Take(std::size_t stand) {
      since_s_[stand] = kTaken;
      --count_;
    }
    [[nodiscard]] bool Has(std::size_t stand) const { return stand < since_s_.size() && since_s_[stand] != kTaken; }
    [[nodiscard]] std::int64_t Since(std::size_t stand) const { return since_s_[stand]; }
    [[nodiscard]] std::size_t Count() const { return count_; }
    [[nodiscard]] std::size_t Stands() const { return since_s_.size(); }

   private:
    static constexpr std::int64_t kTaken = std::numeric_limits<std::int64_t>::min();
    std::vector<std::int64_t> since_s_;  // by stand
    std::size_t count_{};
  };

  // Seconds that tails of one name waited for charge since their last flight.
  struct EnergyWait {
    double seconds{};
    bool whole{true};
    bool open{};
  };

  // Before the day.
  void PlaceFleet();
  [[nodiscard]] const Airframe* AirframeOf(const Tail& tail) const { return airframe_of_[tail.name]; }
  void SetOffers(Tail& tail);

  // A wave, which is a minute of the day.
  struct Wave {
    std::int64_t now_s{};
    const HourPlan& hour;
    bool dense{};
    std::int64_t latest_s{};  // for a departure
  };
  void Release(const HourPlan& hour, std::int64_t now_s);
  void GatherReady(const Wave& wave);
  void PriceOffers(const Tail& tail, std::int64_t now_s);
  void WaitForCharge(Tail& tail, const Wave& wave, std::set<std::pair<std::size_t, bool>>& told);
  void RankDestinations(const Wave& wave);
  [[nodiscard]] bool IsWorthWaiting(std::size_t from, std::size_t to, std::int64_t now_s) const;
  [[nodiscard]] std::vector<std::size_t> OrderOfOrigins(std::int64_t now_s) const;
  void Dispatch(std::size_t origin, const Wave& wave);
  // The tails that can take this edge, best first.
  [[nodiscard]] std::vector<Tail*> Eligible(std::size_t from, std::size_t to, bool dense) const;
  [[nodiscard]] int OnwardLegs(const Tail& tail, std::size_t from) const;

  // A flight or an exchange, tried on the calendar.
  [[nodiscard]] Bookings Group(const std::vector<Tail*>& members, std::size_t last, const Wave& wave);
  [[nodiscard]] Bookings TryGroup(const std::vector<Tail*>& members, std::size_t last, std::int64_t now_s,
                                  std::int64_t latest_s);
  [[nodiscard]] std::optional<Booking> ToFreeStand(Tail& tail, std::size_t destination, std::int64_t now_s,
                                                   std::int64_t latest_s);
  [[nodiscard]] std::optional<Booking> Insert(Tail& tail, std::size_t destination, std::size_t stand, std::int64_t now_s,
                                              std::int64_t latest_s);
  void Undo(const Bookings& bookings);
  void Commit(Bookings& group, std::size_t last, const Wave& wave);
  void Write(const Booking& booking, const Wave& wave, std::int64_t demand_ready_s);
  void Review(const HourPlan& hour);

  [[nodiscard]] bool Powered(std::size_t deck, std::size_t stand) const { return plan_.decks[deck].powered[stand]; }
  [[nodiscard]] bool Preferred(const Tail& tail) const;
  [[nodiscard]] double SocAt(const Tail& tail, std::int64_t when_s) const;
  void Tell(std::size_t from, std::size_t to, Reason reason) {
    reasons_[plan_.PairOf(from, to)] |= static_cast<std::uint16_t>(1u << static_cast<unsigned>(reason));
  }

  const DayPlan& plan_;
  Ranking ranking_;
  GroundVisitSource* visits_;
  double recovery_s_;
  bool by_passengers_;  // the objective
  std::optional<ManualPreference> manual_;  // until somebody has met it

  std::vector<Tail> fleet_;
  std::vector<FreeStands> free_;          // by deck
  std::vector<std::size_t> free_count_;   // the same as the search for rotations wants it
  std::size_t spare_stands_{};            // of all decks together: a flight takes one and frees one
  std::map<std::string, Airframe> airframes_;
  std::vector<const Airframe*> airframe_of_;  // by name of a tail
  ModelOfTail model_of_tail_;
  using OffersKey = std::tuple<std::size_t, const Variant*, double, const Airframe*>;
  std::map<OffersKey, std::unique_ptr<Offers>> offers_;
  ResourceBook book_;
  std::int64_t allowed_{};  // passengers that may still be booked
  std::vector<EnergyWait> energy_wait_;  // by name of a tail
  Timetable day_;

  // Of the hour.
  WaitingPeople waiting_;
  std::size_t next_release_{};
  std::vector<std::deque<Lot>> lots_;              // by pair
  std::vector<std::deque<std::int64_t>> to_come_;  // by pair: when; empty when nobody asks
  std::vector<std::int64_t> served_;               // by pair
  std::vector<std::uint16_t> reasons_;             // by pair
  // Keep the first ranking unrestricted. Only the alternative looks one hop ahead, without growing the search budget on large
  // days.
  bool balance_{};

  // Of the wave.
  std::vector<std::vector<Tail*>> ready_;  // by deck
  std::vector<NextDecks> next_;            // by deck
};

}  // namespace aerodt::models::dispatch
