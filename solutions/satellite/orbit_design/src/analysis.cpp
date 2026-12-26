#include "aerodt/solutions/satellite/orbit_design/analysis.hpp"

#include <algorithm>
#include <cmath>
#include <future>
#include <limits>
#include <stdexcept>
#include <thread>
#include <unordered_map>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/mission_simulation/standin_models.hpp"

namespace aerodt::solutions::satellite::orbit_design {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using mission_simulation::Configuration;
using mission_simulation::Member;
using mission_simulation::StandInCommunicationModel;
using mission_simulation::StandInSatelliteModel;
using mission_simulation::Target;

constexpr std::size_t kMostThreads = 4;
// So many places of a satellite are worth a thread of their own: a day of thirty satellites is 86,400.
constexpr std::size_t kPlacesAThread = 10000;
constexpr double kDayS = 86400.0;

[[nodiscard]] double Percent(std::int64_t part, std::int64_t whole) {
  return RoundToDigits(100.0 * static_cast<double>(part) / static_cast<double>(whole), 1);
}

[[nodiscard]] std::vector<engine::contracts::sdc::SatelliteState> StatesAt(StandInSatelliteModel& model,
                                                                           const std::vector<Member>& members, double time_s) {
  std::vector<engine::contracts::sdc::SatelliteState> states;
  states.reserve(members.size());
  for (const Member& member : members) states.push_back(model.State(member.id, time_s, 0.0, 0.0, 1.0));
  return states;
}

// What one block of samples adds up to. Blocks are put together in the order of time.
struct Tally {
  struct PairRange {
    std::int64_t up{};
    double near_km{std::numeric_limits<double>::infinity()};
    double far_km{0.0};
  };
  // What the bookkeeping of the requested observation is told of one sample.
  struct Moment {
    Opportunity::Satellites observers;
    Opportunity::Satellites connected;
    bool lit{};
  };

  std::int64_t in_shadow{};
  std::int64_t reached{};
  std::int64_t hops{};
  std::vector<PairRange> pairs;
  std::vector<std::vector<std::uint8_t>> station_seen;  // by station, for each sample of the block
  std::vector<std::vector<std::uint8_t>> target_seen;
  std::vector<std::int64_t> target_lit;
  std::vector<Moment> moments;
};

// The design and what stays the same over all the samples.
class Survey {
 public:
  Survey(const Configuration& configuration, const std::vector<Member>& members,
         const std::optional<ObservationRequest>& request)
      : configuration_(configuration),
        members_(members),
        request_(request),
        satellite_(members, configuration.scenario.epoch_unix_s, configuration.parameters.power),
        communication_(members, configuration.stations, configuration.scenario.epoch_unix_s,
                       configuration.parameters.communication),
        pairs_(communication_.Pairs()) {
    for (std::size_t index = 0; index < members.size(); ++index) place_.emplace(members[index].id, index);
    for (std::size_t index = 0; index < configuration.stations.size(); ++index)
      station_place_.emplace(configuration.stations[index].id, index);
    network_.neighbours.resize(members.size());
    for (std::size_t pair = 0; pair < pairs_.size(); ++pair) {
      const std::size_t a = place_.at(pairs_[pair].first);
      const std::size_t b = place_.at(pairs_[pair].second);
      network_.neighbours[a].push_back({b, pair});
      network_.neighbours[b].push_back({a, pair});
    }
    if (!request) return;
    const auto& targets = configuration.targets;
    requested_target_ =
        &*std::find_if(targets.begin(), targets.end(), [&](const Target& target) { return target.id == request->target_id; });
    if (request->station_id) requested_station_ = station_place_.at(*request->station_id);
  }

  [[nodiscard]] const std::vector<StandInCommunicationModel::Pair>& Pairs() const { return pairs_; }

  [[nodiscard]] std::vector<engine::contracts::sdc::SatelliteState> States(double time_s) {
    return StatesAt(satellite_, members_, time_s);
  }
  [[nodiscard]] std::vector<engine::contracts::sdc::LinkState> Links(
      double time_s, std::span<const engine::contracts::sdc::SatelliteState> states) {
    return communication_.Links(time_s, states);
  }

  // Samples `first` to `last`, the last not included. Several threads may ask at once: the two models only read here.
  [[nodiscard]] Tally Count(std::size_t first, std::size_t last) {
    Tally tally;
    tally.pairs.resize(pairs_.size());
    tally.station_seen.assign(configuration_.stations.size(), std::vector<std::uint8_t>(last - first));
    tally.target_seen.assign(configuration_.targets.size(), std::vector<std::uint8_t>(last - first));
    tally.target_lit.resize(configuration_.targets.size());
    if (request_) tally.moments.resize(last - first);
    for (std::size_t index = first; index < last; ++index) CountSample(index, index - first, tally);
    return tally;
  }

 private:
  void CountSample(std::size_t index, std::size_t at, Tally& tally) {
    const double time_s = static_cast<double>(index) * kSampleS;
    const auto states = States(time_s);
    tally.in_shadow += std::count_if(states.begin(), states.end(), [](const auto& state) { return !state.sunlit; });
    std::vector<bool> up(pairs_.size());
    std::vector<std::size_t> grounded;
    std::vector<bool> on_ground(members_.size());
    std::vector<std::size_t> connected;
    std::size_t pair = 0;
    // The links of the pairs come first and in their order, whether they are up or not.
    for (const auto& link : Links(time_s, states)) {
      if (link.kind == engine::contracts::sdc::LinkKind::kInterSatellite) {
        Tally::PairRange& held = tally.pairs[pair];
        held.near_km = MinOf(held.near_km, link.range_km);
        held.far_km = MaxOf(held.far_km, link.range_km);
        if (link.available) {
          ++held.up;
          up[pair] = true;
        }
        ++pair;
        continue;
      }
      const std::size_t satellite = place_.at(link.a);
      const std::size_t station = station_place_.at(link.b);
      tally.station_seen[station][at] = 1;
      if (!on_ground[satellite]) grounded.push_back(satellite);
      on_ground[satellite] = true;
      if (requested_station_ == station) connected.push_back(satellite);
    }
    // How many hops each satellite is from one that sees a station, over the links that are up.
    for (const auto& hops : HopsFrom(grounded, network_, up)) {
      if (!hops) continue;
      ++tally.reached;
      tally.hops += *hops;
    }
    for (std::size_t place = 0; place < configuration_.targets.size(); ++place) {
      const Target& target = configuration_.targets[place];
      const auto above = [&](const auto& state) {
        return mission_simulation::GroundDistanceM(state.latitude_deg, state.longitude_deg, target.latitude_deg,
                                                   target.longitude_deg) <= target.radius_km * 1000.0;
      };
      // Only the requested target needs all who observe it, any other only whether there is one.
      Opportunity::Satellites observers;
      bool over = false;
      if (&target == requested_target_) {
        for (std::size_t satellite = 0; satellite < states.size(); ++satellite) {
          if (above(states[satellite])) observers.insert(satellite);
        }
        over = !observers.empty();
      } else {
        over = std::any_of(states.begin(), states.end(), above);
      }
      const bool lit = over && mission_simulation::SunElevationDeg(target.latitude_deg, target.longitude_deg,
                                                                   configuration_.scenario.epoch_unix_s + time_s) >=
                                   configuration_.parameters.observation.min_sun_elevation_deg;
      tally.target_seen[place][at] = over ? 1 : 0;
      if (lit) ++tally.target_lit[place];
      if (&target != requested_target_) continue;
      Tally::Moment& moment = tally.moments[at];
      moment.observers = std::move(observers);
      moment.lit = lit;
      if (request_->relay) {
        const auto hops = HopsFrom(connected, network_, up);
        for (std::size_t satellite = 0; satellite < hops.size(); ++satellite) {
          if (hops[satellite]) moment.connected.insert(satellite);
        }
      } else {
        moment.connected.insert(connected.begin(), connected.end());
      }
    }
  }

  const Configuration& configuration_;
  const std::vector<Member>& members_;
  const std::optional<ObservationRequest>& request_;
  StandInSatelliteModel satellite_;
  StandInCommunicationModel communication_;
  std::vector<StandInCommunicationModel::Pair> pairs_;
  std::unordered_map<std::string, std::size_t> place_;
  std::unordered_map<std::string, std::size_t> station_place_;
  Network network_;
  const Target* requested_target_{};
  std::optional<std::size_t> requested_station_;
};

[[nodiscard]] std::vector<Tally> CountAll(Survey& survey, std::size_t samples, std::size_t satellites) {
  const std::size_t most = std::clamp<std::size_t>(std::thread::hardware_concurrency(), 1, kMostThreads);
  const std::size_t threads = std::clamp<std::size_t>(samples * satellites / kPlacesAThread, 1, most);
  std::vector<Tally> tallies;
  if (threads == 1) {
    tallies.push_back(survey.Count(0, samples));
    return tallies;
  }
  std::vector<std::future<Tally>> blocks;
  for (std::size_t block = 0; block < threads; ++block) {
    const std::size_t first = samples * block / threads;
    const std::size_t last = samples * (block + 1) / threads;
    blocks.push_back(std::async(std::launch::async, [&survey, first, last] { return survey.Count(first, last); }));
  }
  for (auto& block : blocks) tallies.push_back(block.get());
  return tallies;
}

void AppendTo(std::vector<std::uint8_t>& whole, const std::vector<std::uint8_t>& block) {
  whole.insert(whole.end(), block.begin(), block.end());
}

// The neighbours in a plane: as far apart as the pattern puts them, or, of orbits given one by one, as they were placed.
[[nodiscard]] std::optional<double> NeighbourRangeKm(const Configuration& configuration, const DesignAnalysis& found,
                                                     const std::vector<StandInCommunicationModel::Pair>& pairs) {
  const mission_simulation::Shell& shell = configuration.constellation;
  if (shell.layout != mission_simulation::Shell::Layout::kOrbits) {
    const std::int64_t per_plane = shell.pattern.per_plane;
    if (per_plane <= 1) return std::nullopt;
    return RoundToDigits(2 * found.members.front().orbit.RadiusM() * std::sin(kPi / static_cast<double>(per_plane)) / 1000.0,
                         1);
  }
  std::unordered_map<std::string, std::size_t> place;
  for (std::size_t index = 0; index < found.members.size(); ++index) place.emplace(found.members[index].id, index);
  std::int64_t count = 0;
  foundation::numeric::CompensatedSum apart_m;
  for (const auto& [a, b] : pairs) {
    const std::size_t from = place.at(a);
    const std::size_t to = place.at(b);
    if (found.members[from].plane != found.members[to].plane) continue;
    ++count;
    apart_m.Add(mission_simulation::DistanceM(found.start[from].position_ecef_m, found.start[to].position_ecef_m));
  }
  if (count == 0) return std::nullopt;
  return RoundToDigits(apart_m.Value() / static_cast<double>(count) / 1000.0, 1);
}

}  // namespace

// ---- when something is seen

Access Access::Of(const std::vector<std::uint8_t>& seen, double span_s) {
  Access access;
  std::vector<std::pair<double, double>> intervals;  // each run of samples that see it
  for (std::size_t index = 0; index < seen.size();) {
    std::size_t end = index;
    while (end < seen.size() && seen[end]) ++end;
    if (end == index) {
      ++index;
      continue;
    }
    intervals.emplace_back(static_cast<double>(index) * kSampleS, static_cast<double>(end) * kSampleS);
    index = end;
  }
  double total_s = 0.0;  // whole samples, so nothing is lost in adding
  double longest_wait_s = 0.0;
  double since_s = 0.0;
  for (const auto& [start_s, end_s] : intervals) {
    total_s += end_s - start_s;
    longest_wait_s = MaxOf(longest_wait_s, start_s - since_s);
    since_s = end_s;
    if (access.intervals_s.size() < kIntervalsShown)
      access.intervals_s.emplace_back(static_cast<std::int64_t>(start_s), static_cast<std::int64_t>(end_s));
  }
  longest_wait_s = MaxOf(longest_wait_s, span_s - since_s);
  access.count = static_cast<std::int64_t>(intervals.size());
  access.minutes_per_day = RoundToDigits(total_s / 60.0 * kDayS / span_s, 1);
  if (!intervals.empty()) access.mean_minutes = RoundToDigits(total_s / 60.0 / static_cast<double>(intervals.size()), 1);
  access.max_gap_minutes = RoundToDigits(longest_wait_s / 60.0, 1);
  access.covered_pct = RoundToDigits(100.0 * total_s / span_s, 1);
  return access;
}

void Opportunity::Sample(std::size_t index, Satellites observers, bool lit, const Satellites& connected) {
  if (request_.light != ObservationRequest::Light::kAll && lit != (request_.light == ObservationRequest::Light::kDay))
    observers.clear();
  seen_.at(index) = observers.empty() ? 0 : 1;
  if (request_.station_id) {
    for (const std::size_t satellite : observers) {
      if (previous_.contains(satellite)) continue;
      ++events_;
      // Several opportunities on the same satellite clear at the same instant. Its oldest one
      // gives the longest wait.
      ++waiting_.try_emplace(satellite, Waiting{index, 0}).first->second.count;
    }
    for (const std::size_t satellite : connected) {
      const auto held = waiting_.find(satellite);
      if (held == waiting_.end()) continue;
      longest_ = std::max(longest_, index - held->second.first);
      resolved_ += held->second.count;
      waiting_.erase(held);
    }
  }
  previous_ = std::move(observers);
}

OpportunityReport Opportunity::Report(double span_s) const {
  OpportunityReport report{request_, Access::Of(seen_, span_s), events_, events_ - resolved_, std::nullopt};
  if (events_ > 0 && waiting_.empty()) report.max_wait_minutes = static_cast<double>(longest_) * kSampleS / 60.0;
  return report;
}

std::vector<std::optional<std::int64_t>> HopsFrom(std::span<const std::size_t> sources, const Network& network,
                                                  const std::vector<bool>& up) {
  std::vector<std::optional<std::int64_t>> hops(network.neighbours.size());
  std::vector<std::size_t> queue(sources.begin(), sources.end());
  for (const std::size_t source : sources) hops[source] = 0;
  for (std::size_t next = 0; next < queue.size(); ++next) {
    const std::size_t at = queue[next];
    for (const auto& [other, pair] : network.neighbours[at]) {
      if (hops[other] || !up[pair]) continue;
      hops[other] = *hops[at] + 1;
      queue.push_back(other);
    }
  }
  return hops;
}

// ---- the design

DesignAnalysis Analyse(const Configuration& configuration, double hours, const std::optional<ObservationRequest>& request) {
  if (!(hours >= kShortestHours && hours <= kLongestHours)) throw std::invalid_argument("분석 기간: 1~72시간이어야 합니다.");
  DesignAnalysis found;
  found.members = mission_simulation::MembersOf(configuration.constellation);
  const double epoch_unix_s = configuration.scenario.epoch_unix_s;
  const double span_s = hours * 3600.0;
  const auto samples = static_cast<std::size_t>(foundation::numeric::FloorDivide(span_s, kSampleS));
  const auto total = static_cast<std::int64_t>(samples * found.members.size());
  Survey survey(configuration, found.members, request);
  const std::vector<Tally> tallies = CountAll(survey, samples, found.members.size());

  std::int64_t in_shadow = 0;
  std::int64_t reached = 0;
  std::int64_t hops = 0;
  std::vector<Tally::PairRange> ranges(survey.Pairs().size());
  std::vector<std::vector<std::uint8_t>> station_seen(configuration.stations.size());
  std::vector<std::vector<std::uint8_t>> target_seen(configuration.targets.size());
  std::vector<std::int64_t> target_lit(configuration.targets.size());
  std::optional<Opportunity> opportunity;
  if (request) opportunity.emplace(*request, samples);
  std::size_t sample = 0;
  for (const Tally& tally : tallies) {
    in_shadow += tally.in_shadow;
    reached += tally.reached;
    hops += tally.hops;
    for (std::size_t pair = 0; pair < ranges.size(); ++pair) {
      ranges[pair].up += tally.pairs[pair].up;
      ranges[pair].near_km = MinOf(ranges[pair].near_km, tally.pairs[pair].near_km);
      ranges[pair].far_km = MaxOf(ranges[pair].far_km, tally.pairs[pair].far_km);
    }
    for (std::size_t station = 0; station < station_seen.size(); ++station)
      AppendTo(station_seen[station], tally.station_seen[station]);
    for (std::size_t target = 0; target < target_seen.size(); ++target) {
      AppendTo(target_seen[target], tally.target_seen[target]);
      target_lit[target] += tally.target_lit[target];
    }
    for (const Tally::Moment& moment : tally.moments)
      opportunity->Sample(sample++, moment.observers, moment.lit, moment.connected);
  }
  if (opportunity) found.opportunity = opportunity->Report(span_s);

  std::int64_t up = 0;
  for (std::size_t pair = 0; pair < ranges.size(); ++pair) {
    const auto& [a, b] = survey.Pairs()[pair];
    up += ranges[pair].up;
    found.pairs.push_back({a, b, Percent(ranges[pair].up, static_cast<std::int64_t>(samples)),
                           RoundToDigits(ranges[pair].near_km, 1), RoundToDigits(ranges[pair].far_km, 1)});
  }
  found.network.pairs = static_cast<std::int64_t>(ranges.size());
  if (!ranges.empty()) found.network.availability_pct = Percent(up, static_cast<std::int64_t>(samples * ranges.size()));
  found.network.ground_reach_pct = Percent(reached, total);
  if (reached > 0)
    found.network.mean_hops_to_ground = RoundToDigits(static_cast<double>(hops) / static_cast<double>(reached), 2);

  for (const auto& seen : station_seen) found.stations.push_back(Access::Of(seen, span_s));
  for (std::size_t target = 0; target < target_seen.size(); ++target) {
    found.targets.push_back({Access::Of(target_seen[target], span_s),
                             RoundToDigits(static_cast<double>(target_lit[target]) * kSampleS / 60.0 * kDayS / span_s, 1)});
  }

  found.start = survey.States(0.0);
  found.links = survey.Links(0.0, found.start);
  for (const Member& member : found.members) {
    found.names.push_back(member.id);
    const auto drawn =
        std::any_of(found.rings.begin(), found.rings.end(), [&](const OrbitRing& ring) { return ring.plane == member.plane; });
    if (!drawn)
      found.rings.push_back({member.plane, mission_simulation::RingPoints(member.orbit, epoch_unix_s, 0.0, kRingPoints)});
  }
  if (configuration.constellation.layout == mission_simulation::Shell::Layout::kOrbits) {
    for (std::size_t index = 0; index < found.members.size(); ++index) {
      for (const auto& orbit : configuration.constellation.orbits) {
        if (orbit.id == found.members[index].id && !orbit.name.empty()) found.names[index] = orbit.name;
      }
    }
  }

  const mission_simulation::Orbit& first = found.members.front().orbit;
  const double period_s = first.PeriodS();
  const auto minutes = static_cast<std::int64_t>(foundation::numeric::FloorDivide(2 * period_s, 60.0));
  const mission_simulation::Propagator along(first);
  for (std::int64_t minute = 0; minute <= minutes; ++minute) {
    const auto below =
        mission_simulation::GeodeticOf(along.EarthFixedPosition(epoch_unix_s, static_cast<double>(minute) * 60.0));
    found.ground_track_deg.emplace_back(RoundToDigits(below.latitude_deg, 3), RoundToDigits(below.longitude_deg, 3));
  }
  found.orbit = {
      RoundToDigits(period_s / 60.0, 2),  RoundToDigits(first.RadiusM() * first.MeanMotionRadS() / 1000.0, 3),
      RoundToDigits(kDayS / period_s, 2), RoundToDigits(foundation::numeric::Degrees(first.NodeRateRadS()) * kDayS, 3),
      Percent(in_shadow, total),          NeighbourRangeKm(configuration, found, survey.Pairs())};
  return found;
}

}  // namespace aerodt::solutions::satellite::orbit_design
