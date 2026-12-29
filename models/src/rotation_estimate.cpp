#include "aerodt/models/rotation_estimate.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/planning_energy.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using foundation::geodesy::Geodetic;
using numeric::MaxOf;
using numeric::MinOf;

// ------------------------------------------------------------------------------------------------- calibration

// What everybody takes alike, from the end of the takeoff to the touchdown.
constexpr double kClimbSPerKm = 75.0;
constexpr double kDescentS = 105.0;  // slowing down until the rotors carry
constexpr double kDescentSPerKm = 30.0;
constexpr double kSettleS = 13.0;  // over the pad, beyond the sink from its height
constexpr double kCornerS = 39.0;
constexpr double kTightPlaceS = 15.0;
// The medians of all decks, for one whose surroundings nobody has looked at.
constexpr double kUnsurveyedTakeoffS = 65.0;
constexpr double kUnsurveyedLandingS = 100.0;

// How an airframe cruises, and what its flight takes from the pack.
struct FlightReference {
  std::string_view flight_model;
  double cruise_own_s;       // of every cruise: getting onto the wing
  double cruise_s_per_km;
  double shortest_cruise_s;  // of a way too short for that
  double draw_pct_per_s;     // of the pack, at the reference load, while the rotors carry
  double relief_pct_per_km;  // of that, what the wing saves
};
constexpr std::array<FlightReference, 5> kFlightReferences{{
    {"quad_tilt1600", 56, 15.9, 0, .0755, .258},
    {"kp2a_tilt", 35, 15.6, 125, .0771, .214},
    {"amvlab_tilt8", 45, 15, 0, .0724, .148},
    {"joby_tilt6", 46, 15, 0, .0738, .174},
    {"front_tilt1600", 45, 15, 0, .0726, .154},
}};
constexpr double kGroundPct = 0.8;

// What belongs to a pack: whose airframe it is, and the P95 of what flights without a wait took beyond the estimate, in whole
// points.
struct PackReference {
  double capacity_kwh;
  std::string_view flight_model;
  double charge_buffer_pct;
};
constexpr std::array<PackReference, 3> kPackReferences{{
    {110.0, "quad_tilt1600", 7.0},
    {150.0, "kp2a_tilt", 6.0},
    {200.0, "amvlab_tilt8", 5.0},
}};

[[nodiscard]] const PackReference* PackReferenceOf(double capacity_kwh) {
  const auto found = std::find_if(kPackReferences.begin(), kPackReferences.end(),
                                  [&](const PackReference& item) { return item.capacity_kwh == capacity_kwh; });
  return found == kPackReferences.end() ? nullptr : &*found;
}

[[nodiscard]] const FlightReference* FlightReferenceOf(std::string_view flight_model) {
  const auto found = std::find_if(kFlightReferences.begin(), kFlightReferences.end(),
                                  [&](const FlightReference& item) { return item.flight_model == flight_model; });
  return found == kFlightReferences.end() ? nullptr : &*found;
}

// Many cabins fly on the model of another airframe: it decides, and the pack only for a cabin nobody chose a model for.
[[nodiscard]] const FlightReference* ReferenceOf(const FlownCabin& cabin) {
  if (const FlightReference* const own = FlightReferenceOf(cabin.flight_model)) return own;
  const PackReference* const pack = PackReferenceOf(cabin.pack->capacity_kwh);
  return pack ? FlightReferenceOf(pack->flight_model) : nullptr;
}

[[nodiscard]] double ChargeBuffer(double capacity_kwh) {
  const PackReference* const pack = PackReferenceOf(capacity_kwh);
  return pack ? pack->charge_buffer_pct : 0.0;
}

// ------------------------------------------------------------------------------------------------- energy

[[nodiscard]] double ChargeThreshold(const EnergyProfile& pack, double nominal_pct) {
  // Use available charging headroom, never clip the hard reserve. A mandatory 98% remains 98% even when charging ends at 95%.
  return MaxOf(nominal_pct, MinOf(pack.charge_target_pct, nominal_pct + ChargeBuffer(pack.capacity_kwh)));
}

// What a full cabin draws in the air, against the reference load.
[[nodiscard]] double FullCabinDraw(const EnergyProfile& pack, std::int64_t seats) {
  const double scale = pack.capacity_kwh / pack.reference_capacity_kwh;
  const double relative_mass =
      1 + pack.passenger_mass_kg * (static_cast<double>(seats) / scale - pack.reference_passengers) / pack.reference_mass_kg;
  return numeric::Power(MaxOf(.7, relative_mass), 1.5);
}

// The wait over the deck, on the rotors. It comes on top of the landing reserve. Do not discount it to make a flight fit the
// charger's target or a full pack.
[[nodiscard]] double WaitPct(const EnergyProfile& pack, double full_cabin_draw) {
  const double hover_pct =
      full_cabin_draw * pack.PowerKw(FlightStage::kHold) / pack.reference_capacity_kwh * 100 * kWaitInPackS / 3600;
  return MaxOf(hover_pct, ChargeBuffer(pack.capacity_kwh));
}

}  // namespace

// ------------------------------------------------------------------------------------------------- the way over the network

std::optional<RouteShape> ShapeOf(std::span<const std::string> path, const WaypointPlaces& places) {
  if (path.size() < 3) return std::nullopt;
  std::vector<Geodetic> way;
  way.reserve(path.size());
  for (const std::string& node : path) {
    const auto place = places.find(node);
    if (place == places.end()) return std::nullopt;
    way.push_back(place->second);
  }
  std::vector<double> links_m;
  for (std::size_t i = 1; i < way.size(); ++i) links_m.push_back(foundation::geodesy::GreatCircleDistance(way[i - 1], way[i]));
  const std::vector<RouteTurn> turns = TurnsAlong(way);
  const TerminalLinks ends = CutTerminalLinks(links_m.front(), links_m.back(), turns);
  const auto between = std::span(links_m).subspan(1, links_m.size() - 2);
  double cruise_m = ends.after_climb_m + numeric::Sum(between) + ends.before_approach_m;

  RouteShape shape;
  std::vector<char> tight(way.size(), 0);
  for (const RouteProblem& problem : RouteProblems(way)) {
    // Right behind the climb an aircraft is slow in any case.
    if (problem.rule != RouteRule::kDeparture) tight[problem.place] = 1;
  }
  for (std::size_t i = 0; i < way.size(); ++i) {
    cruise_m -= turns[i].saves_m;
    if (turns[i].is_corner) {
      ++shape.corners;
    } else if (tight[i]) {
      ++shape.tight_places;
    }
  }
  shape.climb_km = ends.climb_m / 1000;
  shape.cruise_km = MaxOf(0.0, cruise_m) / 1000;
  shape.descent_km = ends.approach_m / 1000;
  return shape;
}

// ------------------------------------------------------------------------------------------------- one leg

double LoadFactor(const EnergyProfile& pack, std::int64_t seats, std::int64_t passengers) {
  // A custom TrafficSim cabin still flies the closest real airframe. Do not normalize a 30-passenger manifest to a six-seat
  // calibration.
  const std::int64_t cabin = SeatClassFor(seats).seats;
  if (passengers == cabin) return 1.0;
  const double scale = pack.capacity_kwh / pack.reference_capacity_kwh;
  const double empty_kg = (pack.reference_mass_kg - pack.reference_passengers * pack.passenger_mass_kg) * scale;
  const double full_kg = empty_kg + static_cast<double>(cabin) * pack.passenger_mass_kg;
  const double loaded_kg =
      MaxOf(.7 * pack.reference_mass_kg * scale, empty_kg + static_cast<double>(passengers) * pack.passenger_mass_kg);
  const double factor = numeric::Power(loaded_kg / full_kg, 1.5);
  return factor < 1.0 ? .1 + .9 * factor : factor;
}

LoadedCost LoadedCostOf(const LegEnergy& leg, const EnergyProfile& pack, std::int64_t seats, std::int64_t passengers) {
  const double factor = LoadFactor(pack, seats, passengers);
  const double ground_kwh = leg.fixed_kwh.value_or(leg.kwh);
  const double kwh = ground_kwh + (leg.kwh - ground_kwh) * factor;
  const double needed_pct = pack.low_pct + 100 * kwh / pack.capacity_kwh;
  const double buffered_pct = leg.fixed_kwh ? ChargeThreshold(pack, needed_pct) : needed_pct;
  return {.required_pct = MaxOf(needed_pct + leg.contingency_pct, buffered_pct), .kwh = kwh};
}

PricedOption PriceOption(const RotationOption& option, const std::optional<RouteShape>& shape, const FlownCabin& cabin) {
  const EnergyProfile& pack = *cabin.pack;
  const double full_cabin_draw = FullCabinDraw(pack, cabin.seats);
  PricedOption priced{option, {}, 0.0};
  if (!cabin.flight_model.empty()) priced.energy.contingency_pct = WaitPct(pack, full_cabin_draw);

  const FlightReference* const reference = ReferenceOf(cabin);
  if (!shape || !reference) {
    priced.energy.kwh = EstimateFlightKwh(pack, option.airborne_reference_s);
    priced.required_pct = pack.low_pct + 100 * priced.energy.kwh / pack.capacity_kwh + priced.energy.contingency_pct;
    return priced;
  }
  if (option.surveyed) {
    priced.landing_s = option.landing_s + kSettleS;
  } else {
    priced.takeoff_s = MaxOf(kUnsurveyedTakeoffS, option.takeoff_s);
    priced.whole_takeoff_s = option.whole_takeoff_s || option.takeoff_s <= kUnsurveyedTakeoffS;
    priced.landing_s = MaxOf(kUnsurveyedLandingS, option.landing_s);
    priced.whole_landing_s = option.whole_landing_s || option.landing_s <= kUnsurveyedLandingS;
  }
  priced.climb_s = MaxOf(option.climb_s, kClimbSPerKm * shape->climb_km);
  priced.descent_s = MaxOf(option.descent_s, kDescentS + kDescentSPerKm * shape->descent_km);
  double cruise_s = 0.0;
  if (shape->cruise_km > 0.0) {
    cruise_s = MaxOf(reference->shortest_cruise_s, reference->cruise_own_s + reference->cruise_s_per_km * shape->cruise_km) +
               kCornerS * shape->corners + kTightPlaceS * shape->tight_places;
  }
  const double expected_s =
      priced.takeoff_s + priced.climb_s + MaxOf(cruise_s, option.cruise_s) + priced.descent_s + priced.landing_s;
  const double authored_s = option.takeoff_s + option.air_s + option.landing_s;
  const double total_s = std::ceil(MaxOf(authored_s, expected_s + kWaitAllowanceS));
  priced.air_s = total_s - priced.takeoff_s - priced.landing_s;
  // The battery holds the wait on top of the flight, so it is not flown here a second time.
  const double airborne_pct =
      full_cabin_draw * (reference->draw_pct_per_s * (total_s - kWaitAllowanceS) -
                         reference->relief_pct_per_km * (shape->climb_km + shape->cruise_km + shape->descent_km));
  const double pct = kGroundPct + airborne_pct;
  priced.energy.kwh = pack.capacity_kwh * pct / 100;
  priced.energy.fixed_kwh = pack.capacity_kwh * kGroundPct / 100;
  priced.required_pct = MaxOf(pack.low_pct + pct + priced.energy.contingency_pct, ChargeThreshold(pack, pack.low_pct + pct));
  return priced;
}

double BlockSeconds(const LegOption& leg) {
  return numeric::Sum({leg.gate_out_s, leg.takeoff_s, leg.air_s, leg.landing_s, leg.gate_in_s});
}

}  // namespace aerodt::models
