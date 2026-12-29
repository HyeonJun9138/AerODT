// The legs of a network: what a flight takes over the two decks, at the pads and in the air.

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <iterator>
#include <mutex>
#include <shared_mutex>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/ground_motion.hpp"
#include "aerodt/models/network_slots.hpp"
#include "aerodt/models/route_criteria.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using foundation::geodesy::Geodetic;
using foundation::records::MissingField;
using numeric::MaxOf;

[[nodiscard]] double DistanceBetween(const Geodetic& a, const Geodetic& b) {
  return foundation::geodesy::GreatCircleDistance(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg);
}

// The name of what lies between two nodes, the same from both sides.
[[nodiscard]] ResourceName Between(ResourceName name, const std::string& a, const std::string& b) {
  name.push_back(std::min(a, b));
  name.push_back(std::max(a, b));
  return name;
}

template <typename... Parts>
[[nodiscard]] std::size_t HashOf(const Parts&... parts) {
  std::size_t seed = 0;
  ((seed ^= std::hash<Parts>{}(parts) + 0x9e3779b97f4a7c15ULL + (seed << 6) + (seed >> 2)), ...);
  return seed;
}

struct MemoHash {
  template <typename Key>
  std::size_t operator()(const Key& key) const {
    return std::apply([](const auto&... parts) { return HashOf(parts...); }, key.Parts());
  }
};

// A resource and when it is held, before the times are rounded and set to the clock of the flight.
struct TimedUse {
  ResourceId resource{};
  const std::vector<ResourceId>* any_of{};
  double begin_s{};
  double end_s{};
};

// The slots of one flight. Repeated hits occupy the union, including short loops through a junction.
class SlotUnion {
 public:
  explicit SlotUnion(std::size_t expected) { slots_.reserve(expected); }

  void Add(const TimedUse& use, double shift_s) {
    const double begin_s = shift_s + use.begin_s;
    const double end_s = shift_s + use.end_s;
    if (end_s <= begin_s) return;
    // Outwards, at the second precision of the CSV.
    const std::int64_t first_s = numeric::FloorToInteger(begin_s);
    const std::int64_t last_s = numeric::CeilToInteger(end_s);
    const auto known =
        std::find_if(slots_.begin(), slots_.end(), [&](const Slot& slot) { return slot.resource == use.resource; });
    if (known == slots_.end()) {
      slots_.push_back({use.resource, use.any_of, first_s, last_s});
    } else {
      known->begin_s = std::min(known->begin_s, first_s);
      known->end_s = std::max(known->end_s, last_s);
    }
  }
  void Add(const std::vector<TimedUse>& uses, double shift_s) {
    for (const TimedUse& use : uses) Add(use, shift_s);
  }
  [[nodiscard]] std::vector<Slot> Take() { return std::move(slots_); }

 private:
  std::vector<Slot> slots_;
};

}  // namespace

// ------------------------------------------------------------------------------------------------- what is kept

// One way over a deck.
struct LegNetwork::GroundKey {
  std::string vertiport;
  std::string from;
  std::string to;
  double speed_mps{};
  double shortest_s{};  // it is planned for this long at least
  std::int64_t seats{};
  bool on_carrier{};
  bool inbound{};

  [[nodiscard]] auto Parts() const { return std::tie(vertiport, from, to, speed_mps, shortest_s, seats, on_carrier, inbound); }
  bool operator==(const GroundKey&) const = default;
};

struct LegNetwork::GroundPart {
  std::int64_t total_s{};
  std::int64_t walk_s{};
  std::vector<TimedUse> uses;  // from its begin
};

struct LegNetwork::AirPart {
  std::vector<TimedUse> uses;  // from the end of the takeoff
  std::array<ResourceId, 3> terminal{};  // by SlotKind
  ResourceId landing_meter{};
  ResourceId release_meter{};
};

struct LegNetwork::Pricing {
  PricedOption option;
  mutable std::once_flag air_made;
  mutable std::unique_ptr<const AirPart> air;  // null: no route
};

struct LegNetwork::Memo {
  struct PriceKey {
    const RotationOption* option{};
    std::int64_t seats{};
    std::string flight_model;

    [[nodiscard]] auto Parts() const { return std::tie(option, seats, flight_model); }
    bool operator==(const PriceKey&) const = default;
  };
  struct ExchangeKey {
    struct Side {
      std::string vertiport;
      std::string stand;
      std::int64_t seats{};
      std::string flight_model;
      bool on_carrier{};
      bool operator==(const Side&) const = default;
    };
    Side left;
    Side right;

    [[nodiscard]] auto Parts() const {
      return std::tie(left.vertiport, left.stand, left.seats, left.flight_model, left.on_carrier, right.vertiport, right.stand,
                      right.seats, right.flight_model, right.on_carrier);
    }
    bool operator==(const ExchangeKey&) const = default;
  };

  std::shared_mutex mutex;
  std::unordered_map<PriceKey, std::unique_ptr<const Pricing>, MemoHash> prices;
  std::unordered_map<GroundKey, std::unique_ptr<const GroundPart>, MemoHash> grounds;
  std::unordered_map<ExchangeKey, bool, MemoHash> exchanges;

  // What is kept under the key. It is made without the lock, because a source of ground visits may take its time and locks of
  // its own: two threads may make the same, and the first one stays.
  template <typename Map, typename Make>
  [[nodiscard]] const typename Map::mapped_type& Kept(Map& map, const typename Map::key_type& key, Make&& make) {
    {
      const std::shared_lock reading(mutex);
      if (const auto known = map.find(key); known != map.end()) return known->second;
    }
    auto made = make();
    const std::unique_lock writing(mutex);
    return map.try_emplace(key, std::move(made)).first->second;
  }
};

// ------------------------------------------------------------------------------------------------- the network

LegNetwork::LegNetwork(Decks decks, WaypointPlaces places, std::vector<RotationLeg> legs, const PlanningValues& planning,
                       std::shared_ptr<const EnergyTable> packs, std::shared_ptr<GroundVisitSource> visits)
    : decks_(std::move(decks)),
      places_(std::move(places)),
      legs_(std::move(legs)),
      planning_(planning),
      packs_(std::move(packs)),
      visits_(std::move(visits)),
      resources_(std::make_shared<ResourceTable>()),
      memo_(std::make_unique<Memo>()) {
  std::vector<NetworkLink> links;
  for (std::size_t i = 0; i < legs_.size(); ++i) {
    leg_places_.emplace(NetworkLink{legs_[i].origin, legs_[i].destination}, i);
    for (const RotationOption& option : legs_[i].options) {
      const std::vector<std::string>& path = *option.route_path;
      for (std::size_t n = 1; n < path.size(); ++n) links.push_back({path[n - 1], path[n]});
    }
  }
  for (const auto& [link, crossings] : CrossingsOf(links, places_)) {
    std::vector<TimedCrossing>& timed = crossings_[link];
    for (const auto& [resource, fraction] : crossings) timed.push_back({resources_->Of(resource), fraction});
  }
}

LegNetwork::~LegNetwork() = default;

const RotationLeg* LegNetwork::Find(const std::string& origin, const std::string& destination) const {
  const auto place = leg_places_.find(NetworkLink{origin, destination});
  return place == leg_places_.end() ? nullptr : &legs_[place->second];
}

FlownCabin LegNetwork::CabinOf(std::int64_t seats, std::string flight_model) const {
  return {seats, packs_->ForSeats(static_cast<double>(seats)), std::move(flight_model)};
}

const LegNetwork::Pricing& LegNetwork::PricingOf(const RotationLeg& leg, std::size_t option, const FlownCabin& cabin) const {
  const RotationOption& offered = leg.options.at(option);
  return *memo_->Kept(memo_->prices, {&offered, cabin.seats, cabin.flight_model}, [&] {
    for (const std::string& vertiport : {leg.origin, leg.destination}) {
      if (!decks_.contains(vertiport)) throw MissingField(vertiport);
    }
    auto pricing = std::make_unique<Pricing>();
    pricing->option = PriceOption(offered, ShapeOf(*offered.route_path, places_), cabin);
    return pricing;
  });
}

const PricedOption& LegNetwork::Price(const RotationLeg& leg, std::size_t option, const FlownCabin& cabin) const {
  return PricingOf(leg, option, cabin).option;
}

// ------------------------------------------------------------------------------------------------- over a deck

const LegNetwork::GroundPart* LegNetwork::GroundOf(const GroundKey& key) const {
  return memo_->Kept(memo_->grounds, key, [&] { return MakeGround(key); }).get();
}

std::unique_ptr<const LegNetwork::GroundPart> LegNetwork::MakeGround(const GroundKey& key) const {
  const std::string& vertiport = key.vertiport;
  const auto taxi = decks_.at(vertiport)->taxiways.Between(key.from, key.to);
  if (!taxi || taxi->distance_m <= 0) return nullptr;
  GroundService service;
  double speed_mps = key.speed_mps;
  double hold_s = kGateHoldS;
  if (visits_) {
    auto answer = visits_->Service(vertiport, taxi->nodes, key.seats, key.on_carrier, key.inbound);
    if (!answer) return nullptr;
    service = std::move(*answer);
    speed_mps = visits_->TaxiSpeed(speed_mps, key.on_carrier);
    hold_s = key.inbound ? kTaxiStartStopHoldS : MaxOf(hold_s, static_cast<double>(service.walk_s));
  }
  const PreparedTaxi prepared = Prepare(taxi->points, speed_mps, hold_s);
  if (!prepared.profile) return nullptr;
  // Boarding on a secured carrier is part of the start hold, not an additional taxi. Keep both ends of the empty run out of
  // loaded motion.
  const auto approach_s = static_cast<double>(service.approach_s);
  const double total_s =
      std::ceil(MaxOf(key.shortest_s, approach_s + prepared.duration_s + static_cast<double>(service.returning_s)));
  auto part = std::make_unique<GroundPart>();
  part->total_s = numeric::CeilToInteger(total_s);
  part->walk_s = service.walk_s;
  if (!service.carriers.empty()) {
    ResourceName pool{"carrier_pool", vertiport};
    std::vector<ResourceName> carriers;
    for (const std::string& unit : service.carriers) {
      pool.push_back(unit);
      carriers.push_back({"carrier", vertiport, unit});
    }
    const auto [id, members] = resources_->PoolOf(pool, carriers);
    part->uses.push_back({id, members, 0.0, total_s});
  }
  double passed_s = approach_s + prepared.profile->times_s.front();
  double distance_m = 0.0;
  for (std::size_t i = 1; i < taxi->nodes.size(); ++i) {
    const std::string& node = taxi->nodes[i - 1];
    distance_m += DistanceBetween(taxi->points[i - 1], taxi->points[i]);
    const double reached_s =
        approach_s + prepared.profile->TimeAtDistance(distance_m * prepared.distance_m / taxi->distance_m);
    part->uses.push_back({.resource = resources_->Of(Between({"taxi", vertiport}, node, taxi->nodes[i])),
                          .begin_s = passed_s,
                          .end_s = reached_s + kTaxiGapS});
    if (i > 1) {
      part->uses.push_back(
          {.resource = resources_->Of({"junction", vertiport, node}), .begin_s = passed_s, .end_s = passed_s + kJunctionGapS});
    }
    passed_s = reached_s;
  }
  return part;
}

// ------------------------------------------------------------------------------------------------- in the air

std::unique_ptr<const LegNetwork::AirPart> LegNetwork::MakeAir(const RotationLeg& leg, const PricedOption& option) const {
  const std::vector<std::string>& path = *option.route_path;
  if (path.size() < 3) return nullptr;
  std::vector<Geodetic> joints;  // the nodes between the pads
  for (std::size_t i = 1; i + 1 < path.size(); ++i) {
    const auto place = places_.find(path[i]);
    if (place == places_.end()) return nullptr;
    joints.push_back(place->second);
  }
  // What is cruised of each link: of the first one what is left after the climb, of the last one what comes before the approach.
  std::vector<double> cruised_m{0.0};
  for (std::size_t i = 1; i < joints.size(); ++i) cruised_m.push_back(DistanceBetween(joints[i - 1], joints[i]));
  cruised_m.push_back(0.0);
  const auto takeoff = places_.find(path.front()), landing = places_.find(path.back());
  if (takeoff != places_.end() && landing != places_.end()) {
    std::vector<Geodetic> way{takeoff->second};
    way.insert(way.end(), joints.begin(), joints.end());
    way.push_back(landing->second);
    const std::vector<RouteTurn> turns = TurnsAlong(way);
    const TerminalLinks ends = CutTerminalLinks(DistanceBetween(takeoff->second, joints.front()),
                                                DistanceBetween(joints.back(), landing->second), turns);
    cruised_m.front() = ends.after_climb_m;
    cruised_m.back() = ends.before_approach_m;
    // A curve passes its node at the middle. What it saves is saved to both sides of that.
    for (std::size_t i = 0; i < joints.size(); ++i) {
      for (double* const beside_m : {&cruised_m[i], &cruised_m[i + 1]}) {
        *beside_m = MaxOf(0.0, *beside_m - turns[i + 1].saves_m / 2);
      }
    }
  }
  // Preserve climb and final entry. Spread the calibrated time allowance over cruise distance. A single joint next to both pads
  // has no cruise segment.
  const double total_m = numeric::Sum(cruised_m);
  const double cruise_s = option.air_s - option.descent_s - option.climb_s;
  const bool cruised = joints.size() > 1 || total_m != 0.0;
  std::vector<double> marks_s{0.0, cruised ? option.climb_s : option.air_s - option.descent_s};
  for (std::size_t i = 0; i + 1 < cruised_m.size(); ++i) {
    const double share = total_m != 0.0 ? cruised_m[i] / total_m : i > 0 ? 1 / static_cast<double>(joints.size() - 1) : 0.0;
    if (i > 0) marks_s.push_back(marks_s.back());
    marks_s.back() += cruise_s * share;
  }
  marks_s.push_back(option.air_s);

  auto part = std::make_unique<AirPart>();
  const double crossing_gap_s = MaxOf(static_cast<double>(kWaypointGapS), option.crossing_gap_s);
  for (std::size_t i = 0; i + 1 < path.size(); ++i) {
    const double left_s = marks_s[i];
    const double right_s = marks_s[i + 1];
    const double gap_s = i == 0 || i + 2 == path.size() ? option.terminal_gap_s : option.cruise_gap_s;
    part->uses.push_back({.resource = resources_->Of(Between({"air"}, path[i], path[i + 1])),
                          .begin_s = left_s,
                          .end_s = MaxOf(right_s, left_s + gap_s)});
    if (i > 0) {
      const ResourceId waypoint = resources_->Of({"waypoint", path[i]});
      part->uses.push_back({.resource = waypoint, .begin_s = left_s, .end_s = left_s + crossing_gap_s});
    }
    const auto crossings = crossings_.find(NetworkLink{path[i], path[i + 1]});
    if (crossings == crossings_.end()) continue;
    for (const auto& [resource, fraction] : crossings->second) {
      const double when_s = left_s + fraction * (right_s - left_s);
      part->uses.push_back({.resource = resource, .begin_s = when_s, .end_s = when_s + crossing_gap_s});
    }
  }
  for (const SlotEvent& event : SlotEventsOf(leg.origin, leg.destination, option, planning_)) {
    part->terminal[static_cast<std::size_t>(event.kind)] = resources_->Of({std::string(event.KindText()), event.Key()});
  }
  part->landing_meter = resources_->Of({"landing_meter", option.meter_id});
  part->release_meter = resources_->Of({"release_meter", leg.destination});
  return part;
}

// ------------------------------------------------------------------------------------------------- from stand to stand

double StandToStand::BlockSeconds() const {
  LegOption leg;
  leg.gate_out_s = static_cast<double>(gate_out_s);
  leg.takeoff_s = option->takeoff_s;
  leg.air_s = option->air_s;
  leg.landing_s = option->landing_s;
  leg.gate_in_s = static_cast<double>(gate_in_s);
  return models::BlockSeconds(leg);
}

std::optional<StandToStand> LegNetwork::Plan(const RotationLeg& leg, std::size_t option_index, const std::string& stand,
                                             const std::string& gate, const FlownCabin& cabin, bool on_carrier) const {
  const Pricing& pricing = PricingOf(leg, option_index, cabin);
  const PricedOption& option = pricing.option;
  // With visits the ground times are known here: the option's own were made without them.
  const GroundPart* const out =
      GroundOf({leg.origin, stand, option.from_fato, option.taxi_out_mps,
                visits_ ? planning_.phase_floor.gate_out_s : option.gate_out_s, cabin.seats, on_carrier, false});
  if (!out) return std::nullopt;
  const GroundPart* const in =
      GroundOf({leg.destination, option.to_fato, gate, option.taxi_in_mps,
                visits_ ? planning_.phase_floor.gate_in_s : option.gate_in_s, cabin.seats, on_carrier, true});
  if (!in) return std::nullopt;
  std::call_once(pricing.air_made, [&] { pricing.air = MakeAir(leg, option); });
  const AirPart* const air = pricing.air.get();
  if (!air) return std::nullopt;

  LegOption timed = option;
  timed.gate_out_s = static_cast<double>(out->total_s);
  timed.gate_in_s = static_cast<double>(in->total_s);
  const double handoff_s = timed.gate_out_s + timed.takeoff_s;
  const double touch_s = handoff_s + timed.air_s + timed.landing_s;
  SlotUnion slots(5 + air->uses.size() + out->uses.size() + in->uses.size());
  for (const SlotEvent& event : SlotEventsOf(leg.origin, leg.destination, timed, planning_)) {
    TimedUse use{.resource = air->terminal[static_cast<std::size_t>(event.kind)],
                 .begin_s = event.offset_s,
                 .end_s = event.offset_s + event.headway_s};
    if (event.kind != SlotKind::kArrivalEntry) {
      // The native operator claims the departure pad at admission. On arrival protect vertical descent through taxi-in, not
      // just an instant on the touchdown clock.
      if (event.offset_s == timed.gate_out_s) {
        use.begin_s = 0.0;
        use.end_s = MaxOf(use.end_s, handoff_s + kWaypointGapS);
      } else {
        use.begin_s = touch_s - timed.landing_s;
        use.end_s = touch_s + MaxOf(event.headway_s, timed.gate_in_s);
      }
    }
    slots.Add(use, 0.0);
  }
  if (option.meter_gap_s != 0.0) {
    // The optional PSU meter counts landing starts at a pad or a whole port, separately from the last approach waypoint.
    const double landing_s = touch_s - timed.landing_s;
    slots.Add(TimedUse{.resource = air->landing_meter, .begin_s = landing_s, .end_s = landing_s + option.meter_gap_s}, 0.0);
    // A shared arrival queue also meters releases at the origin. Different flight times can hide a close pair of departures
    // even when both predicted arrival slots are available.
    if (option.meter_id == leg.destination)
      slots.Add(TimedUse{.resource = air->release_meter, .begin_s = 0.0, .end_s = option.meter_gap_s}, 0.0);
  }
  slots.Add(air->uses, handoff_s);
  slots.Add(out->uses, 0.0);
  slots.Add(in->uses, touch_s);
  return StandToStand{&option, out->total_s, in->total_s, in->walk_s, slots.Take()};
}

bool LegNetwork::CanExchange(const StandingAircraft& left, const StandingAircraft& right) const {
  const auto side = [](const StandingAircraft& aircraft) {
    return Memo::ExchangeKey::Side{aircraft.vertiport, aircraft.stand, aircraft.cabin.seats, aircraft.cabin.flight_model,
                                   aircraft.on_carrier};
  };
  return memo_->Kept(memo_->exchanges, {side(left), side(right)}, [&] { return WorkOutExchange(left, right); });
}

bool LegNetwork::WorkOutExchange(const StandingAircraft& left, const StandingAircraft& right) const {
  const auto ways = [&](const StandingAircraft& from, const StandingAircraft& to) {
    std::vector<std::vector<Slot>> found;
    const RotationLeg* const leg = Find(from.vertiport, to.vertiport);
    for (std::size_t i = 0; leg && i < leg->options.size(); ++i) {
      auto flight = Plan(*leg, i, from.stand, to.stand, from.cabin, from.on_carrier);
      if (flight) found.push_back(std::move(flight->slots));
    }
    return found;
  };
  const auto collide = [](const std::vector<Slot>& outgoing, const std::vector<Slot>& incoming) {
    return std::ranges::any_of(incoming, [&](const Slot& in) {
      return std::ranges::any_of(outgoing, [&](const Slot& out) {
        return !out.any_of && out.resource == in.resource && in.begin_s < out.end_s && in.end_s > out.begin_s;
      });
    });
  };
  const auto incoming = ways(right, left);
  return std::ranges::any_of(ways(left, right), [&](const std::vector<Slot>& outgoing) {
    return std::ranges::any_of(incoming, [&](const std::vector<Slot>& other) { return !collide(outgoing, other); });
  });
}

}  // namespace aerodt::models
