#include "aerodt/models/rotation_estimate.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/planning_energy.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using foundation::geodesy::Geodetic;
using numeric::MaxOf;
using numeric::MinOf;

// ------------------------------------------------------------------------------------------------- calibration

// A deck centre to 0.0001 deg with its takeoff and landing heights, and what was measured there. These are medians, not
// per-route or per-flight lookups.
struct MeasuredTerminal {
  double latitude_deg;
  double longitude_deg;
  double height_m;  // of the takeoff and of the landing
  TerminalTimes times;
};
constexpr TerminalTimes::Phase kPooledDeparture = TerminalTimes().departure;
constexpr std::array<MeasuredTerminal, 28> kMeasuredTerminals{{
    {37.5248, 126.9204, 30.0, {{116, 165}, {254, 411}}},
    {37.5122, 127.0718, 30.0, {{38, 92}, {65, 126}}},
    {37.5619, 126.8908, 70.0, {{47, 115}, {77, 123}}},
    {37.53, 126.96, 30.0, {{70, 105}, {127, 220}}},
    {37.5194, 126.8808, 30.0, {{83, 130}, {160, 227}}},
    {37.6281, 127.0269, 30.0, {{91, 144}, {155, 316}}},
    {37.4836, 126.94, 30.0, {{82, 120}, {119, 207}}},
    {37.4753, 126.9834, 30.0, {{87, 153}, {152, 235}}},
    {37.5396, 127.0422, 30.0, {{108, 149}, {177, 237}}},
    {37.6192, 126.9037, 30.0, {{108, 138}, {146, 232}}},
    {37.5474, 127.1193, 30.0, {{36, 74}, {57, 144}}},
    {37.5583, 126.9701, 50.0, {{85, 139}, {147, 227}}},
    {37.4898, 127.0225, 70.0, {{81, 144}, {133, 247}}},
    {37.4901, 126.8735, 30.0, {{62, 110}, {102, 180}}},
    {37.5643, 126.7909, 30.0, {{38, 98}, {59, 131}}},
    {37.6006, 127.0807, 30.0, {{50, 76}, {80, 130}}},
    {37.4969, 127.0997, 30.0, {{52, 108}, {91, 161}}},
    {37.4789, 126.4654, 30.0, {kPooledDeparture, {49, 111}}},  // nobody was measured leaving
    {35.539, 129.3564, 80.0, {{52, 104}, {79, 127}}},
    {35.5556, 129.1316, 80.0, {{52, 121}, {93, 138}}},
    {35.6066, 129.0793, 80.0, {{60, 119}, {87, 153}}},
    {35.563, 129.3095, 50.0, {{64, 120}, {112, 220}}},
    {35.5708, 129.3626, 80.0, {{52, 111}, {93, 135}}},
    {35.5034, 129.4305, 100.0, {{77, 105}, {129, 255}}},
    {35.4945, 129.302, 30.0, {{40, 101}, {67, 130}}},
    {35.5299, 129.3076, 80.0, {{89, 148}, {154, 220}}},
    {35.6365, 129.4323, 30.0, {{102, 135}, {104, 291}}},
    {35.4183, 129.2842, 30.0, {{79, 122}, {133, 251}}},
}};

// How an airframe cruises and what that takes from its pack.
struct NativeReference {
  double capacity_kwh;
  double cruise_intercept_s;
  double cruise_s_per_km;
  double cruise_s_per_link;  // an effective intermediate one
  double cruise_s_per_quarter_turn;
  double residual_s;  // the allowance for what the fit leaves
  double draw_pct_per_s;       // effective SOC points
  double cruise_relief_pct_per_km;
  double ground_pct;  // with the margin of the residual
  // P95 (observed minus predicted consumption) on the low-hold calibration subset, rounded to SOC points per pack (see
  // timetable ADR).
  double charge_buffer_pct;
};
// Per pack; cabin sizes can change.
constexpr std::array<NativeReference, 3> kReferences{{
    {110.0, 15, 19, 12, 42, 22, .085, .38, .8, 3.0},
    {150.0, 38, 12, 27, 32, 40, .083, .325, 3.3, 6.0},
    {200.0, 18, 16, 0, 50, 22, .086, .51, 2.8, 5.0},
}};

[[nodiscard]] const NativeReference* ReferenceOf(double capacity_kwh) {
  const auto found = std::find_if(kReferences.begin(), kReferences.end(),
                                  [&](const NativeReference& item) { return item.capacity_kwh == capacity_kwh; });
  return found == kReferences.end() ? nullptr : &*found;
}

[[nodiscard]] double ChargeBuffer(double capacity_kwh) {
  const NativeReference* const reference = ReferenceOf(capacity_kwh);
  return reference ? reference->charge_buffer_pct : 0.0;
}

constexpr std::string_view kQuadTiltrotor = "quad_tilt1600";
constexpr double kHoverAllowanceS = 60.0;
// The surveyed plan covers a 90 s terminal wait (one extra 30 s sequencing interval beyond the historical minute).
constexpr double kSurveyedHoverAllowanceS = 90.0;

// ------------------------------------------------------------------------------------------------- energy

[[nodiscard]] double ChargeThreshold(const EnergyProfile& pack, double nominal_pct) {
  // Use available charging headroom, never clip the hard reserve. A mandatory 98% remains 98% even when charging ends at 95%.
  return MaxOf(nominal_pct, MinOf(pack.charge_target_pct, nominal_pct + ChargeBuffer(pack.capacity_kwh)));
}

struct HoverAllowance {
  double full_cabin_draw;  // against the reference load
  double contingency_pct;
};

[[nodiscard]] HoverAllowance HoverAllowanceOf(const EnergyProfile& pack, std::int64_t seats, double hold_s) {
  const double scale = pack.capacity_kwh / pack.reference_capacity_kwh;
  const double relative_mass =
      1 + pack.passenger_mass_kg * (static_cast<double>(seats) / scale - pack.reference_passengers) / pack.reference_mass_kg;
  const double full = numeric::Power(MaxOf(.7, relative_mass), 1.5);
  // Hold a hover allowance in addition to the landing reserve. Do not discount it to make a flight fit the charger's target or
  // a full pack.
  const double hover_pct = full * pack.PowerKw(FlightStage::kHold) / pack.reference_capacity_kwh * 100 * hold_s / 3600;
  return {full, MaxOf(hover_pct, ChargeBuffer(pack.capacity_kwh))};
}

}  // namespace

// ------------------------------------------------------------------------------------------------- the way over the network

std::optional<RouteShape> ShapeOf(std::span<const std::string> path, const WaypointPlaces& places) {
  if (path.size() < 3) return std::nullopt;
  std::vector<const Geodetic*> stops;
  for (const std::string& node : path) {
    const auto place = places.find(node);
    if (place == places.end()) return std::nullopt;
    stops.push_back(&place->second);
  }
  std::vector<double> distances_km;
  std::vector<double> bearings_rad;
  for (std::size_t i = 1; i < stops.size(); ++i) {
    const Geodetic& a = *stops[i - 1];
    const Geodetic& b = *stops[i];
    distances_km.push_back(
        foundation::geodesy::GreatCircleDistance(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg) / 1000);
    const double east = (b.longitude_deg - a.longitude_deg) * std::cos(numeric::Radians(a.latitude_deg));
    bearings_rad.push_back(std::atan2(east, b.latitude_deg - a.latitude_deg));
  }
  numeric::CompensatedSum turns_rad;
  for (std::size_t i = 1; i < bearings_rad.size(); ++i)
    turns_rad.Add(std::abs(std::remainder(bearings_rad[i] - bearings_rad[i - 1], 2 * numeric::kPi)));
  const auto middle = std::span(distances_km).subspan(1, distances_km.size() - 2);
  return RouteShape{.outbound_km = distances_km.front(),
                    .inbound_km = distances_km.back(),
                    .middle_km = numeric::Sum(middle),
                    .links = numeric::SumOf(middle, [](double length_km) { return MinOf(1.0, length_km); }),
                    .quarter_turns = turns_rad.Value() / (numeric::kPi / 2)};
}

TerminalTimes TerminalTimesOf(const VertiportLayout& deck) {
  const StoredField<LayoutFrame>& frame = deck.boarding.frame;
  if (!frame || !frame->latitude_deg || !frame->longitude_deg) return {};
  const double latitude_deg = numeric::RoundToDigits(*frame->latitude_deg, 4);
  const double longitude_deg = numeric::RoundToDigits(*frame->longitude_deg, 4);
  for (const MeasuredTerminal& site : kMeasuredTerminals) {
    if (site.latitude_deg == latitude_deg && site.longitude_deg == longitude_deg && deck.takeoff_height_m == site.height_m &&
        deck.landing_height_m == site.height_m) {
      return site.times;
    }
  }
  return {};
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

PricedOption PriceOption(const RotationOption& option, const std::optional<RouteShape>& shape, const TerminalTimes& origin,
                         const TerminalTimes& destination, const FlownCabin& cabin) {
  const EnergyProfile& pack = *cabin.pack;
  const double capacity_kwh = pack.capacity_kwh;
  PricedOption priced{option, {}, 0.0};
  HoverAllowance hover{1.0, 0.0};
  if (!cabin.flight_model.empty()) {
    // The surveyed plan reserves its longer terminal wait once.
    hover = HoverAllowanceOf(pack, cabin.seats, option.surveyed ? kSurveyedHoverAllowanceS : kHoverAllowanceS);
  }
  priced.energy.contingency_pct = hover.contingency_pct;

  const NativeReference* reference = ReferenceOf(capacity_kwh);
  if (!shape || !reference) {
    const double kwh = EstimateFlightKwh(pack, option.airborne_reference_s);
    priced.energy.kwh = kwh;
    priced.required_pct = pack.low_pct + 100 * kwh / capacity_kwh + hover.contingency_pct;
    return priced;
  }
  const auto [up_s, departure_s] = origin.departure;
  const auto [down_s, arrival_s] = destination.arrival;
  const auto up = static_cast<double>(up_s);
  const auto down = static_cast<double>(down_s);
  priced.takeoff_s = MaxOf(up, option.takeoff_s);
  priced.whole_takeoff_s = option.whole_takeoff_s || option.takeoff_s <= up;
  priced.landing_s = MaxOf(down, option.landing_s);
  priced.whole_landing_s = option.whole_landing_s || option.landing_s <= down;
  priced.climb_s = MaxOf(option.climb_s, static_cast<double>(departure_s) + 26 * shape->outbound_km - up);
  priced.descent_s = MaxOf(option.descent_s, static_cast<double>(arrival_s) + 100 * shape->inbound_km - down);
  // Several six-seat research bodies actually fly the same native quad controller as the AirTaxi. Use its timing and
  // normalized draw, not the AMVLab controller's. The pack and charger still belong to the cabin.
  const bool quad = cabin.flight_model == kQuadTiltrotor;
  if (quad) reference = ReferenceOf(110.0);
  // The two uncalibrated winged packages use the winged reference envelope for both cabin sizes, not KP-2A's slower link
  // transitions.
  if (cabin.flight_model == "front_tilt1600" || cabin.flight_model == "joby_tilt6") reference = ReferenceOf(200.0);
  const double cruise_s = shape->middle_km != 0.0
                              ? reference->cruise_intercept_s + reference->cruise_s_per_km * shape->middle_km +
                                    reference->cruise_s_per_link * shape->links +
                                    reference->cruise_s_per_quarter_turn * shape->quarter_turns
                              : 0.0;
  const double authored_s = option.takeoff_s + option.air_s + option.landing_s;
  const double total_s =
      std::ceil(MaxOf(authored_s, priced.takeoff_s + priced.climb_s + MaxOf(cruise_s, option.cruise_s) + priced.descent_s +
                                      priced.landing_s + reference->residual_s));
  const double airborne_pct = MaxOf(
      .06 * total_s, reference->draw_pct_per_s * total_s - reference->cruise_relief_pct_per_km *
                                                               (shape->outbound_km + shape->middle_km + shape->inbound_km));
  const double pct = reference->ground_pct + airborne_pct * (quad ? hover.full_cabin_draw : 1.0);
  priced.air_s = total_s - priced.takeoff_s - priced.landing_s;
  priced.energy.kwh = capacity_kwh * pct / 100;
  priced.energy.fixed_kwh = capacity_kwh * reference->ground_pct / 100;
  priced.required_pct = MaxOf(pack.low_pct + pct + hover.contingency_pct, ChargeThreshold(pack, pack.low_pct + pct));
  return priced;
}

double BlockSeconds(const LegOption& leg) {
  return numeric::Sum({leg.gate_out_s, leg.takeoff_s, leg.air_s, leg.landing_s, leg.gate_in_s});
}

}  // namespace aerodt::models
