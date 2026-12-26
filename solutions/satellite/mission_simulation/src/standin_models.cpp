#include "aerodt/solutions/satellite/mission_simulation/standin_models.hpp"

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>
#include <string_view>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::FloorDivide;
using foundation::numeric::FloorModulo;
using foundation::numeric::FloorToInteger;
using foundation::numeric::Quotient;
using foundation::numeric::RoundToDigits;
using foundation::records::MissingField;
using foundation::records::Number;

[[nodiscard]] Vector Rounded(const Vector& vector, int digits) {
  return {RoundToDigits(vector[0], digits), RoundToDigits(vector[1], digits), RoundToDigits(vector[2], digits)};
}

[[nodiscard]] std::unordered_map<std::string, Propagator> OrbitsOf(std::span<const Member> members) {
  std::unordered_map<std::string, Propagator> orbits;
  for (const Member& member : members) orbits.insert_or_assign(member.id, Propagator(member.orbit));
  return orbits;
}

[[nodiscard]] const Propagator& OrbitOf(const std::unordered_map<std::string, Propagator>& orbits,
                                        const std::string& satellite_id) {
  const auto found = orbits.find(satellite_id);
  if (found == orbits.end()) throw MissingField(satellite_id);
  return found->second;
}

// Each satellite with the next one in its plane and with the same slot of the next plane,
// round the Earth in both directions. A place nobody fills has no link.
[[nodiscard]] std::vector<seats::CommunicationModel::Pair> GridPairs(std::span<const Member> members) {
  if (members.empty()) throw std::invalid_argument("max() iterable argument is empty");
  std::map<std::pair<std::int64_t, std::int64_t>, std::string> grid;
  std::int64_t planes = members[0].plane;
  std::int64_t per_plane = members[0].slot;
  for (const Member& member : members) {
    grid[{member.plane, member.slot}] = member.id;
    planes = std::max(planes, member.plane);
    per_plane = std::max(per_plane, member.slot);
  }
  ++planes;
  ++per_plane;
  std::set<seats::CommunicationModel::Pair> pairs;
  for (const Member& member : members) {
    for (const auto& place : {std::pair(member.plane, FloorModulo(member.slot + 1, per_plane)),
                              std::pair(FloorModulo(member.plane + 1, planes), member.slot)}) {
      const auto other = grid.find(place);
      if (other == grid.end() || other->second.empty() || other->second == member.id) continue;
      pairs.insert(std::minmax(member.id, other->second));
    }
  }
  return {pairs.begin(), pairs.end()};
}

[[nodiscard]] double DelayMs(double distance_m) { return RoundToDigits(distance_m / kLightSpeedMps * 1000.0, 2); }

}  // namespace

StandInSatelliteModel::StandInSatelliteModel(std::span<const Member> members, double epoch_unix_s, const PowerParameters& power)
    : orbits_(OrbitsOf(members)), epoch_unix_s_(epoch_unix_s), power_(power) {}

seats::SatelliteState StandInSatelliteModel::State(const std::string& satellite_id, double time_s, double step_s, double load_w,
                                                   double battery_soc) {
  const EarthFixedMotion motion = OrbitOf(orbits_, satellite_id).EarthFixedState(epoch_unix_s_, time_s);
  const Geodetic place = GeodeticOf(motion.position_m);
  const bool lit = Sunlit(motion.inertial_position_m, SunDirectionEci(epoch_unix_s_ + time_s));
  const Number generation_w = lit ? power_.panel_w : Number(0.0);
  const double soc = battery_soc + Quotient((generation_w - load_w) * step_s / 3600.0, power_.battery_wh);
  seats::SatelliteState state;
  state.id = satellite_id;
  state.time_s = time_s;
  state.position_ecef_m = Rounded(motion.position_m, 1);
  state.velocity_ecef_mps = Rounded(motion.velocity_mps, 3);
  state.latitude_deg = RoundToDigits(place.latitude_deg, 4);
  state.longitude_deg = RoundToDigits(place.longitude_deg, 4);
  state.altitude_km = RoundToDigits(place.altitude_m / 1000.0, 2);
  state.sunlit = lit;
  state.battery_soc = ClampOf(soc, 0.0, 1.0);
  state.generation_w = generation_w;
  state.load_w = load_w;
  return state;
}

StandInCommunicationModel::StandInCommunicationModel(std::span<const Member> members, std::span<const Station> stations,
                                                     double epoch_unix_s, const CommunicationParameters& parameters)
    : orbits_(OrbitsOf(members)), epoch_unix_s_(epoch_unix_s), parameters_(parameters), pairs_(GridPairs(members)) {
  for (const Station& station : stations)
    ground_.push_back({station, SurfacePoint(station.latitude_deg, station.longitude_deg)});
}

std::vector<seats::LinkState> StandInCommunicationModel::Links(double, std::span<const seats::SatelliteState> satellites) {
  std::unordered_map<std::string_view, const Vector*> positions;
  positions.reserve(satellites.size());
  for (const auto& satellite : satellites) positions[satellite.id] = &satellite.position_ecef_m;
  const auto position_of = [&](const std::string& satellite_id) -> const Vector& {
    const auto found = positions.find(satellite_id);
    if (found == positions.end()) throw MissingField(satellite_id);
    return *found->second;
  };
  std::vector<seats::LinkState> links;
  links.reserve(pairs_.size() + satellites.size());
  const double reach_m = parameters_.isl_max_range_km * 1000.0;
  for (const auto& [a, b] : pairs_) {
    const Vector& one = position_of(a);
    const Vector& two = position_of(b);
    const double distance_m = DistanceM(one, two);
    const bool up = distance_m <= reach_m && LineOfSight(one, two);
    seats::LinkState link;
    link.id = a + "|" + b;
    link.a = a;
    link.b = b;
    link.kind = seats::LinkKind::kInterSatellite;
    link.available = up;
    link.range_km = RoundToDigits(distance_m / 1000.0, 1);
    link.delay_ms = DelayMs(distance_m);
    link.loss = up ? parameters_.isl_loss : Number(1.0);
    link.capacity_mbps = up ? parameters_.isl_capacity_mbps : Number(0.0);
    links.push_back(std::move(link));
  }
  for (const auto& [station, ground] : ground_) {
    for (const auto& satellite : satellites) {
      const double elevation_deg = ElevationDeg(ground, satellite.position_ecef_m);
      if (!(elevation_deg >= station.min_elevation_deg)) continue;
      const double distance_m = DistanceM(ground, satellite.position_ecef_m);
      // Loss falls away as the satellite climbs from the mask towards overhead.
      const double loss = parameters_.ground_loss_at_mask * std::exp(-(elevation_deg - station.min_elevation_deg) / 12.0);
      seats::LinkState link;
      link.id = satellite.id + "|" + station.id;
      link.a = satellite.id;
      link.b = station.id;
      link.kind = seats::LinkKind::kGround;
      link.available = true;
      link.range_km = RoundToDigits(distance_m / 1000.0, 1);
      link.elevation_deg = RoundToDigits(elevation_deg, 1);
      link.delay_ms = DelayMs(distance_m);
      link.loss = RoundToDigits(loss, 4);
      link.capacity_mbps = parameters_.ground_capacity_mbps;
      links.push_back(std::move(link));
    }
  }
  return links;
}

std::optional<double> StandInCommunicationModel::NextGroundContactS(const std::string& satellite_id, double time_s,
                                                                    double horizon_s, double step_s) {
  if (const auto held = next_contact_.find(satellite_id); held != next_contact_.end()) {
    const auto& [contact_s, look_again_s] = held->second;
    if (contact_s ? time_s <= *contact_s : time_s < look_again_s) return contact_s;
  }
  const Propagator& orbit = OrbitOf(orbits_, satellite_id);
  for (double at_s = time_s; at_s <= time_s + horizon_s; at_s += step_s) {
    const Vector position = orbit.EarthFixedPosition(epoch_unix_s_, at_s);
    const bool seen = std::any_of(ground_.begin(), ground_.end(), [&](const Ground& ground) {
      return ElevationDeg(ground.position_ecef_m, position) >= ground.station.min_elevation_deg;
    });
    if (!seen) continue;
    next_contact_[satellite_id] = {at_s, at_s};
    return at_s;
  }
  // Nothing within the horizon: ask again once half of it has passed.
  next_contact_[satellite_id] = {std::nullopt, time_s + horizon_s / 2};
  return std::nullopt;
}

StandInObservationModel::StandInObservationModel(std::span<const Target> targets, double epoch_unix_s,
                                                 const ObservationParameters& parameters, std::string seed)
    : targets_(targets.begin(), targets.end()), epoch_unix_s_(epoch_unix_s), parameters_(parameters), seed_(std::move(seed)) {}

seats::SceneDescription StandInObservationModel::Describe(const std::string& satellite_id, const std::string& target_id,
                                                          const std::string& interval) const {
  const auto digest = foundation::hash::Sha256(seed_ + "|" + satellite_id + "|" + target_id + "|" + interval);
  seats::SceneDescription scene;
  scene.content = "standin_descriptor";
  scene.cloud_fraction = RoundToDigits(digest[0] / 255.0, 3);
  scene.objects = digest[1] % 12;
  return scene;
}

std::vector<seats::Scene> StandInObservationModel::Scenes(double time_s, double,
                                                          std::span<const seats::SatelliteState> satellites) {
  std::vector<seats::Scene> scenes;
  for (const Target& target : targets_) {
    if (SunElevationDeg(target.latitude_deg, target.longitude_deg, epoch_unix_s_ + time_s) < parameters_.min_sun_elevation_deg)
      continue;
    for (const auto& satellite : satellites) {
      if (GroundDistanceM(satellite.latitude_deg, satellite.longitude_deg, target.latitude_deg, target.longitude_deg) >
          target.radius_km * 1000.0) {
        continue;
      }
      const std::pair key(satellite.id, target.id);
      const auto last = last_taken_s_.find(key);
      if (time_s - (last == last_taken_s_.end() ? -1e18 : last->second) < parameters_.capture_interval_s) continue;
      last_taken_s_[key] = time_s;
      const std::string interval = std::to_string(FloorToInteger(FloorDivide(time_s, parameters_.capture_interval_s)));
      scenes.push_back({satellite.id, target.id, time_s, satellite.latitude_deg, satellite.longitude_deg, parameters_.scene_mb,
                        Describe(satellite.id, target.id, interval)});
    }
  }
  return scenes;
}

seats::Capacity StandInResourceModel::CapacityOf(const std::string&) { return {parameters_.storage_mb, 1}; }

double StandInMissionExecutionModel::AnalysisSeconds(const std::string&, double size_mb) {
  return size_mb * mission_.analysis_s_per_mb;
}

double StandInMissionExecutionModel::TransferMegabytes(const seats::LinkState& link, double step_s) {
  // Lost frames are sent again, so loss is paid for in throughput.
  return link.capacity_mbps * (1.0 - link.loss) / 8.0 * step_s;
}

double StandInMissionExecutionModel::LoadW(bool computing, bool transmitting) {
  return power_.base_load_w + (computing ? power_.compute_load_w : 0.0) + (transmitting ? power_.transmit_load_w : 0.0);
}

seats::SimulationModels BuildModels(const Configuration& configuration, std::span<const Member> members) {
  const double epoch_unix_s = configuration.scenario.epoch_unix_s;
  const Parameters& parameters = configuration.parameters;
  return {std::make_shared<StandInSatelliteModel>(members, epoch_unix_s, parameters.power),
          std::make_shared<StandInCommunicationModel>(members, configuration.stations, epoch_unix_s, parameters.communication),
          std::make_shared<StandInObservationModel>(configuration.targets, epoch_unix_s, parameters.observation,
                                                    configuration.scenario.seed),
          std::make_shared<StandInResourceModel>(parameters.resource),
          std::make_shared<StandInMissionExecutionModel>(parameters.mission, parameters.power)};
}

}  // namespace aerodt::solutions::satellite::mission_simulation
