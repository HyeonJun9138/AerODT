#include "aerodt/engine/simulation/manual_altitude.hpp"

#include <cmath>
#include <tuple>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

namespace {

constexpr double kMetresPerDegree = 111320;
constexpr double kBlendM = 250;  // beside the platform the offset ends over this distance

// From 1 before `near` to 0 beyond `far`, without a corner.
[[nodiscard]] double Fade(double value, double near, double far) {
  const double t = MaxOf(0., MinOf(1., (value - near) / (far - near)));
  return 1 - t * t * (3 - 2 * t);
}

}  // namespace

DeckDatum DeckDatum::Of(const models::VertiportLayout& layout) {
  DeckDatum deck;
  if (const auto& frame = layout.boarding.frame) {
    if (frame->latitude_deg) deck.latitude_deg = *frame->latitude_deg;
    if (frame->longitude_deg) deck.longitude_deg = *frame->longitude_deg;
  }
  if (const auto& platform = layout.boarding.platform; platform && platform->corners) {
    for (const models::EastNorth& corner : *platform->corners)
      deck.radius_m = MaxOf(deck.radius_m, Hypot(corner.east_m, corner.north_m));
  }
  return deck;
}

double FleetAltitude(const DeckDatum& deck, double reference_m, double contact_height_m, double latitude_deg,
                     double longitude_deg, double altitude_m) {
  if (!deck.latitude_deg || !deck.longitude_deg) return altitude_m;
  for (const double value :
       {reference_m, contact_height_m, latitude_deg, longitude_deg, altitude_m, *deck.latitude_deg, *deck.longitude_deg}) {
    if (!std::isfinite(value)) return altitude_m;
  }
  const double east = (longitude_deg - *deck.longitude_deg) * kMetresPerDegree * std::cos(Radians(*deck.latitude_deg));
  const double north = (latitude_deg - *deck.latitude_deg) * kMetresPerDegree;

  const double delta = contact_height_m + .03 - reference_m;  // 3 cm of paint
  const double amount = delta * Fade(Hypot(east, north), deck.radius_m, deck.radius_m + kBlendM);
  if (amount == 0) return altitude_m;
  constexpr double kBlendBottomM = 10.;
  const double blend_top = MaxOf(150., kBlendBottomM + 1.6 * MaxOf(0., delta));
  if (altitude_m >= reference_m + blend_top) return altitude_m;
  double low = altitude_m, high = altitude_m - amount;
  if (high < low) std::swap(low, high);
  // What is displayed grows with the height, also over a deck that is drawn higher: the blend is long enough for that.
  for (int step = 0; step < 40; ++step) {
    const double middle = (low + high) / 2;
    const double displayed = middle + amount * Fade(middle - reference_m, kBlendBottomM, blend_top);
    (displayed < altitude_m ? low : high) = middle;
  }
  return (low + high) / 2;
}

double RegisteredAltitude(ScenarioEngine& engine, const models::FlightRow* flight, double latitude_deg, double longitude_deg,
                          double altitude_m, const ContactHeights& heights) {
  if (!flight) return altitude_m;
  struct Candidate {
    double distance_m;
    const std::string* vertiport;
    DeckDatum deck;
    double height_m;
  };
  std::optional<Candidate> nearest;
  for (const auto& [vertiport, height] : heights) {
    if (vertiport != flight->origin && vertiport != flight->destination) continue;
    const DeckDatum deck = DeckDatum::Of(*engine.Layout(vertiport));
    if (!deck.latitude_deg || !deck.longitude_deg) continue;
    const double distance =
        Hypot((latitude_deg - *deck.latitude_deg) * kMetresPerDegree,
              (longitude_deg - *deck.longitude_deg) * kMetresPerDegree * std::cos(Radians(*deck.latitude_deg)));
    if (!(distance <= deck.radius_m + kBlendM)) continue;
    if (!nearest || std::tie(distance, vertiport) < std::tie(nearest->distance_m, *nearest->vertiport))
      nearest = Candidate{distance, &vertiport, deck, height};
  }
  if (!nearest) return altitude_m;
  return FleetAltitude(nearest->deck, engine.DeckHeightOf(*nearest->vertiport), nearest->height_m, latitude_deg, longitude_deg,
                       altitude_m);
}

}  // namespace aerodt::engine::simulation
