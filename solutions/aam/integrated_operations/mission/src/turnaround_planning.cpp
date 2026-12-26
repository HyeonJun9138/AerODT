#include "aerodt/solutions/aam/mission/turnaround_planning.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

namespace numeric = foundation::numeric;
namespace simulation = engine::simulation;
using foundation::geodesy::GroundPoint;
using foundation::records::MissingField;
using foundation::records::ProblemKind;
using models::EastNorth;
using models::FlightStage;

// The pilot of a route limits its lift to this. Twelve seconds more go to accelerating and capturing, which the terminal
// medians already contain.
constexpr double kMostLiftMps = 2.0;
constexpr double kLeastRateMps = 0.1;
constexpr double kLiftCaptureS = 12.0;

// "fato:VP001:F1" -> "F1"
[[nodiscard]] std::string PadName(const std::string& node) {
  const std::size_t colon = node.rfind(':');
  if (colon == std::string::npos) throw std::out_of_range("list index out of range");
  return node.substr(colon + 1);
}

[[nodiscard]] double Between(const EastNorth& a, const EastNorth& b) {
  return numeric::Distance(std::array{a.east_m, a.north_m}, std::array{b.east_m, b.north_m});
}

[[nodiscard]] double Between(const GroundPoint& a, const GroundPoint& b) {
  return numeric::Distance(std::array{a.north_m, a.east_m}, std::array{b.north_m, b.east_m});
}

[[nodiscard]] double HeadingDeg(const GroundPoint& a, const GroundPoint& b) {
  return numeric::FloorModulo(numeric::Degrees(std::atan2(b.east_m - a.east_m, b.north_m - a.north_m)), 360.0);
}

// Seconds a full cabin was seen to take at the door and the stair, out of the building and back into it.
struct CabinService {
  std::int64_t seats;
  std::int64_t boarding_s;
  std::int64_t alighting_s;
};
constexpr CabinService kCabinService[]{{2, 30, 30}, {4, 78, 58}, {6, 56, 30}};

}  // namespace

// ------------------------------------------------------------------------------------------------------ over the roofs

void VerticalSeconds::Raise(models::RotationOption& option) const {
  const auto raise = [](double& seconds, bool& whole, const std::optional<std::int64_t>& least) {
    if (!least || static_cast<double>(*least) <= seconds) return;
    seconds = static_cast<double>(*least);
    whole = true;
  };
  raise(option.takeoff_s, option.whole_takeoff_s, takeoff_s);
  raise(option.landing_s, option.whole_landing_s, landing_s);
  option.surveyed = true;
}

PlanningSurvey::PlanningSurvey(Sources sources)
    : sources_(std::move(sources)),
      clearance_(sources_.obstacles,
                 [terrain = sources_.terrain](double latitude_deg, double longitude_deg) {
                   return simulation::SampleHeight(terrain.get(), latitude_deg, longitude_deg);
                 },
                 sources_.turn_capture_m, sources_.terrain_window) {}

std::optional<double> PlanningSurvey::Ground(double latitude_deg, double longitude_deg) const {
  return simulation::SampleHeight(sources_.terrain.get(), latitude_deg, longitude_deg);
}

double PlanningSurvey::DeckAltitude(const std::string& port) {
  if (const auto known = deck_altitudes_m_.find(port); known != deck_altitudes_m_.end()) return known->second;
  const TimetablePort* const found = FindPort(*sources_.ports, port);
  if (!found) throw MissingField(port);
  const double altitude_m =
      simulation::DeckHeight(found->vertiport.layout, [this](double latitude_deg, double longitude_deg) {
        return Ground(latitude_deg, longitude_deg);
      });
  return deck_altitudes_m_.emplace(port, altitude_m).first->second;
}

foundation::records::OrderedMap<std::string, std::string> PlanningSurvey::BlockedPads(const models::RouteNetwork& network) {
  foundation::records::OrderedMap<std::string, std::string> problems;
  for (const models::FatoEndpoint& pad : network.Pads()) {
    if (!FindPort(*sources_.ports, pad.vertiport)) continue;
    const double deck_m = DeckAltitude(pad.vertiport);
    if (!pad.platform_height_m) throw MissingField("platform_height_m");
    try {
      (void)clearance_.CheckPad(pad.latitude_deg, pad.longitude_deg, deck_m, deck_m - *pad.platform_height_m,
                                pad.name.value_or(""));
    } catch (const std::exception& problem) {
      if (!foundation::records::IsOneOf(problem, {ProblemKind::kValue})) throw;
      problems.Set(pad.id, problem.what());
    }
  }
  return problems;
}

VerticalSeconds PlanningSurvey::Vertical(const models::FlightPlan& plan, const models::ResolvedAirPath& supplied) {
  const auto deck_at = [this](const std::string& port) { return DeckAltitude(port); };
  const auto ground = [this](double latitude_deg, double longitude_deg) { return Ground(latitude_deg, longitude_deg); };
  // Stands in for ground that nobody knows.
  const double decks_m = (DeckAltitude(plan.departure.vertiport) + DeckAltitude(plan.arrival.vertiport)) / 2.0;
  const auto altitude_of = [&](const models::PlanPoint& point) {
    return simulation::ResolveHeight(point.altitude_m, point.datum, point.latitude_deg, point.longitude_deg, decks_m, deck_at,
                                     ground);
  };
  VerticalSeconds least;
  const auto raise = [](std::optional<std::int64_t>& seconds, double needed_s) {
    seconds = std::max(seconds.value_or(INT64_MIN), numeric::CeilToInteger(needed_s));
  };
  for (const auto& phase : simulation::ProjectedPhases(plan, &supplied, altitude_of, deck_at, &clearance_)) {
    if (phase->stage != FlightStage::kTakeoff && phase->stage != FlightStage::kLanding) continue;
    const double height_m = std::abs(phase->points.front().altitude_m - phase->points.back().altitude_m);
    if (phase->stage == FlightStage::kTakeoff) {
      const double rate_mps = numeric::MaxOf(kLeastRateMps, numeric::MinOf(kMostLiftMps, phase->speed_mps));
      raise(least.takeoff_s, height_m / rate_mps + kLiftCaptureS);
    } else {
      const double rate_mps = numeric::MaxOf(kLeastRateMps, numeric::MinOf(sources_.landing_rate_mps, phase->speed_mps));
      raise(least.landing_s, simulation::VerticalLandingSeconds(height_m, rate_mps));
    }
  }
  return least;
}

VerticalSeconds PlanningSurvey::Clear(const models::FlightPlan& plan, const models::RouteNetwork& network,
                                      const std::vector<std::string>& route) {
  if (route.empty()) throw std::out_of_range("list index out of range");
  return Vertical(plan, models::ResolveRoute(network, route, route.front(), route.back()));
}

VerticalSeconds PlanningSurvey::ClearApproved(const std::string& origin, const std::string& destination,
                                              const models::RouteNetwork& network, const std::vector<std::string>& route,
                                              double layer_m) {
  if (route.empty()) throw std::out_of_range("list index out of range");
  models::ResolvedAirPath supplied = models::ResolveRoute(network, route, route.front(), route.back());
  // The same nodes and the same layer that are exported in the schedule.
  if (layer_m != 0.0) {
    for (std::size_t i = 1; i + 1 < supplied.waypoints.size(); ++i) supplied.waypoints[i].altitude_m += layer_m;
  }
  models::PlanRequest request;
  request.from_vertiport = origin;
  request.to_vertiport = destination;
  request.from_fato = PadName(route.front());
  request.to_fato = PadName(route.back());
  request.seat_capacity = 4;
  const TimetablePort* const departure = FindPort(*sources_.ports, origin);
  const TimetablePort* const arrival = FindPort(*sources_.ports, destination);
  const models::FlightPlan plan = models::BuildPlan(request, {.departure = departure ? &departure->vertiport : nullptr,
                                                              .arrival = arrival ? &arrival->vertiport : nullptr,
                                                              .network = network,
                                                              .air_taxi = sources_.aircraft->air_taxi,
                                                              .aircraft = sources_.aircraft->choice,
                                                              .door = sources_.aircraft->door,
                                                              .profile = sources_.profile,
                                                              .supplied = &supplied});
  return Vertical(plan, supplied);
}

// ------------------------------------------------------------------------------------------------------ at the stands

GroundVisits::GroundVisits(std::shared_ptr<const TimetablePorts> ports, models::CatalogSource catalog)
    : ports_(std::move(ports)), catalog_(std::move(catalog)) {}

const TimetablePort& GroundVisits::PortOf(const std::string& vertiport) const {
  const TimetablePort* const port = FindPort(*ports_, vertiport);
  if (!port) throw MissingField(vertiport);
  return *port;
}

bool GroundVisits::Fits(const std::string& vertiport, const std::string& asset_id, const std::string& stand,
                        const std::string& pad) {
  const TimetablePort& port = PortOf(vertiport);
  return asset_id.empty() || models::Fits(port.markings, catalog_()->At(asset_id).extent_m, stand, pad);
}

bool GroundVisits::OnCarrier(std::int64_t seats, const std::string& aircraft_id, const std::string& asset_id) {
  return simulation::OnSkids(asset_id.empty() ? models::SeatClassFor(seats).asset_id : std::string_view(asset_id), aircraft_id);
}

double GroundVisits::TaxiSpeed(double speed_mps, bool on_carrier) {
  return on_carrier ? numeric::MinOf(speed_mps, simulation::kCarryMps) : speed_mps;
}

std::int64_t GroundVisits::WalkSeconds(const std::string& vertiport, const std::string& stand, std::int64_t seats,
                                       bool inbound) const {
  const models::BoardingDeck& deck = PortOf(vertiport).vertiport.layout.boarding;
  const auto room = std::ranges::find_if(deck.boarding_points, [&](const models::BoardingDeck::BoardingPoint& point) {
    return *point.gate == stand;
  });
  if (room == deck.boarding_points.end()) return 0;
  const models::BoardingDeck::Stand* const place = deck.StandOf(stand);
  if (!place) throw MissingField(stand);
  const double distance_m = Between(*place->center, *room->center);
  const std::int64_t cabin = models::SeatClassFor(seats).seats;
  const auto service = std::ranges::find(kCabinService, cabin, &CabinService::seats);
  const double walk_s =
      distance_m / models::kWalkMps + static_cast<double>(seats) * models::kSpacingS + models::kEnterS + 4.0;
  return std::max(inbound ? service->alighting_s : service->boarding_s, numeric::CeilToInteger(walk_s));
}

const simulation::CarrierHomes& GroundVisits::BaysOf(const std::string& vertiport) {
  {
    const std::lock_guard lock(mutex_);
    if (const auto known = bays_.find(vertiport); known != bays_.end()) return known->second;
  }
  const TimetablePort& port = PortOf(vertiport);
  auto homes = simulation::CarrierBays(vertiport, {port.ground, port.vertiport.layout.taxiways});
  const std::lock_guard lock(mutex_);
  return bays_.emplace(vertiport, std::move(homes)).first->second;
}

std::optional<GroundVisits::CarrierAccess> GroundVisits::Access(const std::string& vertiport,
                                                                const std::vector<std::string>& nodes, bool inbound) {
  Way way(vertiport, nodes, inbound);
  {
    const std::lock_guard lock(mutex_);
    if (const auto known = access_.find(way); known != access_.end()) return known->second;
  }
  auto access = WorkOut(vertiport, nodes, inbound);
  const std::lock_guard lock(mutex_);
  return access_.emplace(std::move(way), std::move(access)).first->second;
}

std::optional<GroundVisits::CarrierAccess> GroundVisits::WorkOut(const std::string& vertiport,
                                                                 const std::vector<std::string>& nodes, bool inbound) {
  const TimetablePort& port = PortOf(vertiport);
  const models::TaxiwayGraph& taxiways = port.vertiport.layout.taxiways;
  std::vector<GroundPoint> line;
  for (const std::string& id : nodes) {
    const auto node = std::ranges::find(taxiways.Nodes(), id, &models::TaxiwayGraph::Node::id);
    if (node == taxiways.Nodes().end()) throw MissingField(id);
    line.push_back({node->position->north_m, node->position->east_m});
  }
  std::vector<double> stretches_m;
  for (std::size_t i = 1; i < line.size(); ++i) stretches_m.push_back(Between(line[i - 1], line[i]));
  if (numeric::Sum(stretches_m) < 2.0 * simulation::kCarrierClearM) return std::nullopt;

  struct Visit {
    double approach_s;
    double returning_s;
    std::string carrier;
    auto operator<=>(const Visit&) const = default;
  };
  std::vector<Visit> visits;
  const simulation::CarrierDeck deck{port.ground, taxiways};
  for (const auto& [carrier, home] : BaysOf(vertiport)) {
    try {
      simulation::SkidTransfer job(
          {.equipment = carrier, .line = line, .inbound = inbound, .heading_deg = HeadingDeg(line[0], line[1])}, deck, home);
      const double approach_s = job.Run()->DurationS();
      job.Unload(HeadingDeg(line[line.size() - 2], line.back()));
      visits.push_back({approach_s, job.Run()->DurationS(), carrier});
    } catch (const simulation::CarrierRouteUnavailable&) {
      continue;  // another one may get there
    }
  }
  if (visits.empty()) return std::nullopt;
  // A common envelope, so that any free carrier that gets there can take the slot. Only the two nearest: a distant spare would
  // lengthen every reservation.
  std::ranges::stable_sort(visits, {}, [](const Visit& visit) { return visit.approach_s + visit.returning_s; });
  if (visits.size() > 2) visits.resize(2);
  std::ranges::sort(visits);
  constexpr double kCouplingS = simulation::kCarrierGripS + simulation::kCarrierLiftS;
  const double approach_s = std::ranges::max(visits, {}, &Visit::approach_s).approach_s;
  const double returning_s = std::ranges::max(visits, {}, &Visit::returning_s).returning_s;
  CarrierAccess access{numeric::CeilToInteger(approach_s + kCouplingS), numeric::CeilToInteger(returning_s + kCouplingS), {}};
  for (Visit& visit : visits) access.carriers.push_back(std::move(visit.carrier));
  return access;
}

std::optional<models::GroundService> GroundVisits::Service(const std::string& vertiport, const std::vector<std::string>& nodes,
                                                           std::int64_t seats, bool on_carrier, bool inbound) {
  if (nodes.empty()) throw std::out_of_range("list index out of range");
  const std::int64_t walk_s = WalkSeconds(vertiport, inbound ? nodes.back() : nodes.front(), seats, inbound);
  if (!on_carrier) return models::GroundService{.walk_s = walk_s};
  auto access = Access(vertiport, nodes, inbound);
  if (!access) return std::nullopt;
  return models::GroundService{walk_s, access->approach_s, access->returning_s, std::move(access->carriers)};
}

}  // namespace aerodt::solutions::aam::mission
