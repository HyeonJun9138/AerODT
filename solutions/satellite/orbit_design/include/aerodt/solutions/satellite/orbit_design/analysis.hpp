#pragma once

// Orbit design analysis: what a constellation gives before any operation is simulated.
//
// Given a shell (height, inclination, planes, satellites per plane, phasing) or orbits listed one
// by one (a close cluster), the ground stations and the observation targets, it steps the
// geometry over a day and counts: how long each station sees a satellite, how often each target
// is revisited, how much of the orbit is in shadow, and how much of the time a satellite can
// reach the ground through the inter-satellite links. It uses the same geometry and the same link
// rule as the run's stand-in models, so a design looked at here behaves the same when it is run.
//
// Stateless: the same design gives the same answer, and nothing is kept. The samples are shared
// out over a few threads; what each counted is put together in the order of time, so their number
// changes nothing.

#include <array>
#include <cstddef>
#include <cstdint>
#include <map>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"
#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

namespace aerodt::solutions::satellite::orbit_design {

inline constexpr double kSampleS = 30.0;
inline constexpr std::int64_t kRingPoints = 73;
inline constexpr double kShortestHours = 1.0;
inline constexpr double kLongestHours = 72.0;

// When a station or a target has a satellite: `seen` tells it for each sample.
struct Access {
  static constexpr std::size_t kIntervalsShown = 200;

  std::int64_t count{};
  double minutes_per_day{};
  std::optional<double> mean_minutes;  // of a pass, nothing without one
  double max_gap_minutes{};            // the longest wait, before the first and after the last included
  double covered_pct{};
  std::vector<std::pair<std::int64_t, std::int64_t>> intervals_s;  // start and end, the first kIntervalsShown

  [[nodiscard]] static Access Of(const std::vector<std::uint8_t>& seen, double span_s);
  void WriteTo(foundation::records::Json& record) const;
};

// One observation to be brought down: which target, by daylight or not, and to which station.
struct ObservationRequest {
  enum class Light { kAll, kDay, kNight };

  std::string target_id;
  std::optional<std::string> station_id;
  Light light{Light::kAll};
  bool relay{};  // by way of other satellites too

  // Throws std::invalid_argument for one that does not fit `configuration`.
  [[nodiscard]] static ObservationRequest FromRecord(const foundation::records::Json& record,
                                                     const mission_simulation::Configuration& configuration);
};

struct OpportunityReport {
  ObservationRequest request;
  Access access;
  std::int64_t events{};
  std::int64_t unresolved{};               // never brought down in the time looked over
  std::optional<double> max_wait_minutes;  // nothing while one still waits

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One observation per satellite on entering the requested window.
//
// The observing satellite holds its observation until there is a complete path to the chosen
// station at one sample. This estimates access, not transfer time.
class Opportunity {
 public:
  using Satellites = std::set<std::size_t>;  // by their place among the satellites

  Opportunity(ObservationRequest request, std::size_t samples) : request_(std::move(request)), seen_(samples) {}

  // The samples come in the order of time. `lit`: the Sun is up over the target. `connected`: who has a path to the station.
  void Sample(std::size_t index, Satellites observers, bool lit, const Satellites& connected);
  [[nodiscard]] OpportunityReport Report(double span_s) const;

 private:
  struct Waiting {
    std::size_t first{};  // the sample its oldest observation was made at
    std::int64_t count{};
  };

  ObservationRequest request_;
  std::vector<std::uint8_t> seen_;
  Satellites previous_;
  std::map<std::size_t, Waiting> waiting_;
  std::int64_t events_{};
  std::int64_t resolved_{};
  std::size_t longest_{};  // in samples
};

// Who has links with whom. Satellites and pairs by their place among them.
struct Network {
  struct Neighbour {
    std::size_t satellite{};
    std::size_t pair{};
  };
  std::vector<std::vector<Neighbour>> neighbours;  // of each satellite
};
// How many hops each satellite is from the nearest of `sources`, over the pairs that are up. Nothing for one that is cut off.
[[nodiscard]] std::vector<std::optional<std::int64_t>> HopsFrom(std::span<const std::size_t> sources, const Network& network,
                                                                const std::vector<bool>& up);

struct OrbitFigures {
  double period_min{};
  double speed_km_s{};
  double revolutions_per_day{};
  double node_drift_deg_per_day{};
  double shadow_pct{};
  std::optional<double> neighbour_range_km;  // to the next satellite in the plane
};

// One inter-satellite link: its share of the time up and how near and far its two ends come.
struct PairFigures {
  std::string a;
  std::string b;
  double available_pct{};
  double min_range_km{};
  double max_range_km{};
};

struct NetworkFigures {
  std::int64_t pairs{};
  std::optional<double> availability_pct;
  double ground_reach_pct{};  // of the time a satellite has a path to the ground
  std::optional<double> mean_hops_to_ground;
};

struct TargetFigures {
  Access access;
  double daylight_minutes_per_day{};
};

struct OrbitRing {
  std::int64_t plane{};
  std::vector<mission_simulation::Vector> points;
};

// Figures and drawing data for one design.
struct DesignAnalysis {
  std::optional<OpportunityReport> opportunity;
  OrbitFigures orbit;
  std::vector<PairFigures> pairs;
  NetworkFigures network;
  std::vector<Access> stations;        // in the order of the configuration
  std::vector<TargetFigures> targets;  // likewise
  // Where everything is at the start.
  std::vector<mission_simulation::Member> members;
  std::vector<std::string> names;  // the ones they are shown by
  std::vector<engine::contracts::sdc::SatelliteState> start;
  std::vector<engine::contracts::sdc::LinkState> links;
  std::vector<OrbitRing> rings;                             // one for each plane
  std::vector<std::pair<double, double>> ground_track_deg;  // of the first satellite, two turns, a point a minute

  // `document` is the configuration that was analysed, whose stations and targets are written out with their figures.
  [[nodiscard]] foundation::records::Json ToRecord(const foundation::records::Json& document,
                                                   const foundation::records::Number& hours) const;
};

// `hours` to look over, kShortestHours to kLongestHours. Throws std::invalid_argument for any other.
[[nodiscard]] DesignAnalysis Analyse(const mission_simulation::Configuration& configuration, double hours,
                                     const std::optional<ObservationRequest>& request = {});

}  // namespace aerodt::solutions::satellite::orbit_design
