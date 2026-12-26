#pragma once

// Timed resources for the UAM timetable search: the calendar of everything that only one flight at a time can use, and what
// one leg takes of it on both decks and in the air. Times are relative to off-block.
//
// Who plans with it makes a LegNetwork of one request, asks it for the legs from stand to stand, and books their slots in a
// ResourceBook of its own:
//
//   ResourceBook book(network.Resources());
//   if (const auto flight = network.Plan(leg, option, "G1", "G4", cabin, false)) {
//     if (const auto opening = book.Find(earliest_s, flight->slots, latest_s)) book.Reserve(opening->start_s, opening->slots);
//   }
//
// The intersection test deliberately uses horizontal projections. AGL routes cannot be separated vertically without terrain
// and a flown altitude profile.

#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <shared_mutex>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/rotation_estimate.hpp"
#include "aerodt/models/schedule_planning.hpp"

namespace aerodt::models {

// Simulation planning assumptions, independent of live PSU clearances.
inline constexpr std::int64_t kTaxiGapS = 4;
inline constexpr std::int64_t kJunctionGapS = 12;
inline constexpr std::int64_t kWaypointGapS = 15;

// ------------------------------------------------------------------------------------------------- the resources

// The kind of a resource, then what tells it from the others of that kind:
//   taxi VP G1 J1, junction VP J1, carrier VP K1, charger VP G1    on the deck of a vertiport
//   fato fato:VP:F1, arrival_entry entry:VP:N7                     the slots of schedule_planning.hpp
//   landing_meter ID, release_meter VP                             the queue of a pad or of a whole port
//   air N1 N2, waypoint N1, crossing N1 N2 N3 N4                   links, nodes, and links that cross without a node
using ResourceName = std::vector<std::string>;
using ResourceId = std::uint32_t;

// The resources of a search by number, so that calendars are found without comparing names. A number is given at first use,
// and with two searches at once that may differ from run to run: no answer may depend on it. Any thread may ask.
class ResourceTable {
 public:
  // One of several resources, whichever is free.
  struct Pool {
    ResourceId id{};
    const std::vector<ResourceId>* members{};  // belongs to the table
  };

  [[nodiscard]] ResourceId Of(const ResourceName& name);
  [[nodiscard]] Pool PoolOf(const ResourceName& name, std::span<const ResourceName> members);
  [[nodiscard]] const ResourceName& NameOf(ResourceId id) const;

 private:
  struct Hash {
    std::size_t operator()(const ResourceName& name) const;
  };
  mutable std::shared_mutex mutex_;
  std::unordered_map<ResourceName, ResourceId, Hash> ids_;
  std::deque<ResourceName> names_;
  std::unordered_map<ResourceId, std::vector<ResourceId>> pools_;
};

// A resource and when a flight holds it, in whole seconds after its off-block. The end is not part of it.
struct Slot {
  ResourceId resource{};
  const std::vector<ResourceId>* any_of{};  // of a pool: its members
  std::int64_t begin_s{};
  std::int64_t end_s{};
};

// Non-overlapping half-open intervals. A trial can be undone in full.
class ResourceBook {
 public:
  struct Opening {
    std::int64_t start_s{};
    std::vector<Slot> slots;  // exactly what to reserve or undo: instead of each pool the member that is free
  };

  // The numbers of the slots are those of this table.
  explicit ResourceBook(std::shared_ptr<ResourceTable> resources) : resources_(std::move(resources)) {}

  // The first off-block from `start_s` to `latest_s` at which every slot is free. Writes nothing.
  [[nodiscard]] std::optional<Opening> Find(std::int64_t start_s, std::span<const Slot> slots, double latest_s) const;
  void Reserve(std::int64_t start_s, std::span<const Slot> slots);
  // Takes back what was reserved. Throws std::out_of_range when it was not.
  void Undo(std::int64_t start_s, std::span<const Slot> slots);

  // A socket serves its own stand. A tail keeps it until disconnect. Answers how long it charges: recovery time is not
  // credited as guaranteed charging time.
  //
  // Reserved stand ownership already excludes simultaneous users. The connection is recorded too so that the final overlap
  // audit checks that invariant.
  double Charge(std::string_view vertiport, std::string_view stand, double connected_s, double departure_s, double recovery_s);

  // How often each kind was booked, in the order of first use. Throws std::invalid_argument, with the words the user is shown,
  // when two bookings of a resource overlap.
  [[nodiscard]] foundation::records::OrderedMap<std::string, std::int64_t> Audit() const;

 private:
  struct Booking {
    std::int64_t begin_s;
    std::int64_t end_s;
    auto operator<=>(const Booking&) const = default;
  };
  struct Connection {
    double begin_s;
    double end_s;
    auto operator<=>(const Connection&) const = default;
  };
  struct Calendar {
    std::vector<Booking> bookings;  // by begin
    bool used{false};
  };

  [[nodiscard]] std::int64_t FreeFrom(ResourceId resource, const Slot& slot, std::int64_t start_s) const;
  [[nodiscard]] std::int64_t FreeFrom(const Slot& slot, std::int64_t start_s) const;
  [[nodiscard]] Calendar& CalendarOf(ResourceId resource);

  std::shared_ptr<ResourceTable> resources_;
  std::vector<Calendar> calendars_;  // by number
  std::unordered_map<ResourceId, std::vector<Connection>> connections_;  // of the chargers
  std::vector<ResourceId> used_;                                         // both, in the order of first use
};

// ------------------------------------------------------------------------------------------------- where links cross

struct NetworkLink {
  std::string from;
  std::string to;
  auto operator<=>(const NetworkLink&) const = default;

  struct Hash {
    std::size_t operator()(const NetworkLink& link) const;
  };
};

struct LinkCrossing {
  ResourceName resource;
  double fraction{};  // of the way along the link
};

// Along each directed link, the interior points where another link crosses it that has no node in common. Links to a node that
// nobody has placed are passed over.
[[nodiscard]] foundation::records::OrderedMap<NetworkLink, std::vector<LinkCrossing>, NetworkLink::Hash> CrossingsOf(
    std::span<const NetworkLink> links, const WaypointPlaces& places);

// ------------------------------------------------------------------------------------------------- the ground

// What the people and the carriers of a deck add to one taxi between a stand and a pad.
struct GroundService {
  std::int64_t walk_s{};       // of the passengers, to their seats or from them
  std::int64_t approach_s{};   // of the carrier to the aircraft, coupling included
  std::int64_t returning_s{};  // of the carrier after it has set the aircraft down
  std::vector<std::string> carriers;  // any of these can do it; none for an aircraft on its own wheels
};

// Asked from several threads at once; the same question always gets the same answer.
class GroundVisitSource {
 public:
  virtual ~GroundVisitSource() = default;
  // Whether the airframe may use the deck, and the stand and the pad that are named (empty: not asked).
  [[nodiscard]] virtual bool Fits(const std::string& vertiport, const std::string& asset_id, const std::string& stand,
                                  const std::string& pad) = 0;
  // Whether the aircraft stands on skids and is carried over the deck. `asset_id` may be empty.
  [[nodiscard]] virtual bool OnCarrier(std::int64_t seats, const std::string& aircraft_id, const std::string& asset_id) = 0;
  [[nodiscard]] virtual double TaxiSpeed(double speed_mps, bool on_carrier) = 0;
  // `nodes` from the stand to the pad, or back when it is `inbound`. Nothing when no carrier gets there.
  [[nodiscard]] virtual std::optional<GroundService> Service(const std::string& vertiport,
                                                             const std::vector<std::string>& nodes, std::int64_t seats,
                                                             bool on_carrier, bool inbound) = 0;
};

// ------------------------------------------------------------------------------------------------- the legs

// All ways a request found from one deck to another.
struct RotationLeg {
  std::string origin;
  std::string destination;
  std::vector<RotationOption> options;
};

// A flight from a stand to a stand.
struct StandToStand {
  const PricedOption* option{};  // belongs to the network
  std::int64_t gate_out_s{};     // instead of those of the option
  std::int64_t gate_in_s{};
  std::int64_t alighting_s{};  // until the last passenger has left the aircraft
  std::vector<Slot> slots;

  [[nodiscard]] double BlockSeconds() const;  // from off-block to in-block
};

// An aircraft at a stand, as an exchange looks at it.
struct StandingAircraft {
  std::string vertiport;
  std::string stand;
  FlownCabin cabin;
  bool on_carrier{};
};

// Reusable route geometry for one request. Bookings belong to each trial. What was worked out once is kept as long as the
// network lives: never retain a day's network across requests. Any thread may ask.
class LegNetwork {
 public:
  using Decks = std::unordered_map<std::string, std::shared_ptr<const VertiportLayout>>;  // by vertiport

  // `visits` may be null: then an aircraft taxis as its option says, and nobody walks or carries.
  LegNetwork(Decks decks, WaypointPlaces places, std::vector<RotationLeg> legs, const PlanningValues& planning,
             std::shared_ptr<const EnergyTable> packs, std::shared_ptr<GroundVisitSource> visits);
  ~LegNetwork();
  LegNetwork(const LegNetwork&) = delete;
  LegNetwork& operator=(const LegNetwork&) = delete;

  [[nodiscard]] const std::vector<RotationLeg>& Legs() const { return legs_; }
  [[nodiscard]] const RotationLeg* Find(const std::string& origin, const std::string& destination) const;
  [[nodiscard]] const PlanningValues& Planning() const { return planning_; }
  [[nodiscard]] GroundVisitSource* Visits() const { return visits_.get(); }
  [[nodiscard]] const std::shared_ptr<ResourceTable>& Resources() const { return resources_; }
  [[nodiscard]] FlownCabin CabinOf(std::int64_t seats, std::string flight_model = {}) const;

  // One of the leg's options with the times and the energy to expect. The answer belongs to the network.
  // Throws MissingField with the name of a vertiport that has no deck.
  [[nodiscard]] const PricedOption& Price(const RotationLeg& leg, std::size_t option, const FlownCabin& cabin) const;
  // The same from a stand to a stand, with everything it takes. Nothing when there is no way over one of the decks or no
  // route between them.
  [[nodiscard]] std::optional<StandToStand> Plan(const RotationLeg& leg, std::size_t option, const std::string& stand,
                                                 const std::string& gate, const FlownCabin& cabin, bool on_carrier) const;
  // Necessary condition for the PSU's simultaneous two-tail release: whether the two aircraft can swap their stands.
  //
  // A later start cannot untangle two relative intervals that already overlap. Every pair of pad alternatives is checked once,
  // ignoring pools: the live calendar must still choose the carrier and verify all slots.
  [[nodiscard]] bool CanExchange(const StandingAircraft& left, const StandingAircraft& right) const;

 private:
  struct GroundKey;
  struct GroundPart;
  struct AirPart;
  struct Pricing;
  struct Memo;

  [[nodiscard]] const Pricing& PricingOf(const RotationLeg& leg, std::size_t option, const FlownCabin& cabin) const;
  [[nodiscard]] const GroundPart* GroundOf(const GroundKey& key) const;
  [[nodiscard]] std::unique_ptr<const GroundPart> MakeGround(const GroundKey& key) const;
  [[nodiscard]] std::unique_ptr<const AirPart> MakeAir(const RotationLeg& leg, const PricedOption& option) const;
  [[nodiscard]] bool WorkOutExchange(const StandingAircraft& left, const StandingAircraft& right) const;

  struct Deck {
    std::shared_ptr<const VertiportLayout> layout;
    TerminalTimes times;
  };
  struct TimedCrossing {
    ResourceId resource;
    double fraction;
  };

  std::unordered_map<std::string, Deck> decks_;
  WaypointPlaces places_;
  std::vector<RotationLeg> legs_;
  std::unordered_map<NetworkLink, std::size_t, NetworkLink::Hash> leg_places_;  // from deck to deck -> index into legs_
  PlanningValues planning_;
  std::shared_ptr<const EnergyTable> packs_;
  std::shared_ptr<GroundVisitSource> visits_;
  std::shared_ptr<ResourceTable> resources_;
  std::unordered_map<NetworkLink, std::vector<TimedCrossing>, NetworkLink::Hash> crossings_;
  std::unique_ptr<Memo> memo_;
};

}  // namespace aerodt::models
