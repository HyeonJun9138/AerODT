#include "aerodt/engine/simulation/radio_coverage.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <utility>

namespace aerodt::engine::simulation {
namespace {

using foundation::geodesy::LonLat;
using foundation::geodesy::LonLatBox;
using foundation::numeric::Degrees;
using foundation::numeric::kPi;
using foundation::numeric::Power;

constexpr double kKtbMwHz = 1.380649e-23 * 290 * 1000;
constexpr int kMaxOutput = 65;
constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr double kEarthDiameterM = 2 * kEffectiveEarthM;
// Below this normalized intrusion an edge takes nothing from the link (ITU-R P.526-16, 4.1).
constexpr double kNoIntrusion = -0.78;
// Two samples of a profile closer than this are one.
constexpr double kSamePlace = 1e-10;

// The plain root of the sum of the squares, as numpy's hypot answers it here; numeric::Hypot corrects the last bit.
[[nodiscard]] double Length(double x, double y) { return std::sqrt(x * x + y * y); }
[[nodiscard]] double Decibel(double ratio) { return 10 * std::log10(ratio); }
[[nodiscard]] double Shown(double value) { return foundation::numeric::RoundToDigits(value, 4); }
[[nodiscard]] double Within(double value, double high) { return value < 0.0 ? 0.0 : value > high ? high : value; }

// A place in columns and rows of the grid.
struct Pixel {
  double column{};
  double row{};
};

[[nodiscard]] Pixel PixelOf(const RadioGrid& grid, const LonLat& place) {
  // Retain exact grid-node identity despite subtraction of large longitudes.
  const auto nearest = [](double value, int count) { return Within(std::nearbyint(value * 1e9) / 1e9, count - 1); };
  return {nearest((place.longitude_deg - grid.bounds.west_deg) / grid.column_deg, grid.cols),
          nearest((grid.bounds.north_deg - place.latitude_deg) / grid.row_deg, grid.rows)};
}

// Where a ray crosses the lines of one axis on which the ground below it changes: the nodes, between which the terrain is
// interpolated, and the middles between them, where one roof ends and the next begins. As fractions of the ray, ascending.
class Crossings {
 public:
  Crossings(double start, double delta) : start_(start), delta_(delta) {
    if (delta == 0) return;
    step_ = delta > 0 ? 0.5 : -0.5;
    line_ = delta > 0 ? std::floor(2 * start) / 2 + 0.5 : std::ceil(2 * start) / 2 - 0.5;
    Read();
    while (next_ <= kSamePlace) Advance();
  }
  // 1 or more behind the last one.
  [[nodiscard]] double Next() const { return next_; }
  void Advance() {
    line_ += step_;
    Read();
  }

 private:
  void Read() { next_ = (line_ - start_) / delta_; }

  double start_;
  double delta_;
  double step_{};
  double line_{};
  double next_{1.0};
};

// Sample every crossed roof cell and terrain knot, including short corner crossings: `visit(fraction)` for the start, for each
// crossing, for the middle of each stretch between two of them and for the end.
template <typename Visit>
void AlongRay(const Pixel& from, double dx, double dy, Visit&& visit) {
  Crossings columns(from.column, dx);
  Crossings rows(from.row, dy);
  double last = 0.0;
  visit(0.0);
  while (true) {
    const double cut = std::min(columns.Next(), rows.Next());
    const bool end = !(cut < 1 - kSamePlace);
    const double fraction = end ? 1.0 : cut;
    visit((last + fraction) / 2);
    visit(fraction);
    if (end) return;
    last = cut;
    if (columns.Next() == cut) columns.Advance();
    if (rows.Next() == cut) rows.Advance();
  }
}

// A link the power of which nobody asks for has a reason instead; the reasons are those of a point.
struct Budget {
  std::optional<RadioReason> unknown;
  bool line_of_sight{};
  double power_dbm{};
};

// One site as the points of the area see it.
class SiteLinks {
 public:
  SiteLinks(const RadioGrid& grid, const RadioSite& site, const RadioSettings& settings)
      : grid_(grid),
        site_(site),
        altitude_m_(settings.altitude_m),
        eirp_dbm_(site.service == RadioService::kAdsb ? settings.aircraft_eirp_dbm : site.eirp_dbm),
        wavelength_m_(kLightMps / (site.frequency_mhz * 1e6)),
        near_field_m_(std::max(1.0, wavelength_m_)),
        pixel_(PixelOf(grid, site.place)),
        foot_(grid.At(pixel_.column, pixel_.row)),
        antenna_m_(foot_.terrain_m + site.height_m) {}

  [[nodiscard]] Budget At(const LonLat& point) const {
    RadioLink link;
    return Evaluate(point, link, [](double, const RadioGrid::Heights&, double) {});
  }

  // With the budget in `link` and the ground below the ray in its profile.
  [[nodiscard]] Budget InDetail(const LonLat& point, RadioLink& link) const {
    struct Sample {
      double fraction{};
      RadioGrid::Heights ground;
      double ray_m{};
    };
    std::vector<Sample> samples;
    const Budget budget = Evaluate(point, link, [&](double fraction, const RadioGrid::Heights& ground, double ray_m) {
      samples.push_back({fraction, ground, ray_m});
    });
    if (budget.unknown) return budget;
    for (std::size_t i = 0; i < samples.size(); ++i) {
      const auto& [fraction, ground, ray_m] = samples[i];
      if (i > 0 && !(fraction - samples[i - 1].fraction > kSamePlace)) continue;
      link.profile.push_back(
          {Shown(fraction * link.distance_m), Shown(ground.terrain_m), Shown(ground.terrain_m + ground.roof_m), Shown(ray_m)});
    }
    for (double* const value : {&link.distance_m, &link.fspl_db, &link.antenna_loss_db, &link.diffraction_db}) {
      *value = Shown(*value);
    }
    return budget;
  }

 private:
  template <typename Visit>
  [[nodiscard]] Budget Evaluate(const LonLat& point, RadioLink& link, Visit&& visit) const {
    const Pixel end = PixelOf(grid_, point);
    const double dx = end.column - pixel_.column;
    const double dy = end.row - pixel_.row;
    const double last_column = grid_.cols - 1;
    const double last_row = grid_.rows - 1;
    const auto ground_at = [&](double fraction) {
      return grid_.At(Within(pixel_.column + dx * fraction, last_column), Within(pixel_.row + dy * fraction, last_row));
    };
    const RadioGrid::Heights under = ground_at(1.0);
    const double dz = under.terrain_m + altitude_m_ - antenna_m_;
    const double east = (point.longitude_deg - site_.place.longitude_deg) * grid_.east_scale;
    const double north = (point.latitude_deg - site_.place.latitude_deg) * grid_.north_scale;
    const double horizontal = Length(east, north);
    const double distance = Length(horizontal, dz);
    const double safe_distance = std::max(1.0, distance);
    const double slant = horizontal / safe_distance;
    const double reach = wavelength_m_ * safe_distance;
    // An edge `clearance` above it with clearance^2 * weight >= 0.61 f (1 - f) lies below kNoIntrusion (0.78^2 = 0.6084).
    const double weight = slant * slant * 2 / reach;
    // A vertical ray has no intervening horizontal terrain or roof edge.
    const bool has_edges = horizontal > 1e-6;
    bool terrain_known = true;
    bool building_known = true;
    bool line_of_sight = true;
    struct Edge {
      double intrusion{-kInfinity};
      double fraction{};
      double clearance_m{};
      bool building{};
    };
    Edge worst;
    AlongRay(pixel_, dx, dy, [&](double fraction) {
      const RadioGrid::Heights ground = fraction == 0.0 ? foot_ : fraction == 1.0 ? under : ground_at(fraction);
      terrain_known = terrain_known && !std::isnan(ground.terrain_m);
      building_known = building_known && !std::isnan(ground.roof_m);
      const double bulge = horizontal * horizontal * fraction * (1 - fraction) / kEarthDiameterM;
      const double ray = antenna_m_ + dz * fraction - bulge;
      visit(fraction, ground, ray);
      if (fraction == 0.0 || fraction == 1.0) return;
      const double clearance = ray - ground.terrain_m - ground.roof_m;
      line_of_sight = line_of_sight && !(clearance <= 0);
      const double middle = fraction * (1 - fraction);
      if (!has_edges || (clearance > 0 && clearance * clearance * weight >= 0.61 * middle)) return;
      // ITU-R P.526-16 4.1. Approximate each obstacle as a single edge, retaining the maximum normalized intrusion along
      // the path.
      const double intrusion = -(clearance * slant) * std::sqrt(2 / (reach * middle));
      if (intrusion > worst.intrusion) worst = {intrusion, fraction, clearance, ground.roof_m > 0};
    });
    if (!terrain_known) return {RadioReason::kUnknownTerrain};
    if (!building_known) return {RadioReason::kUnknownBuilding};
    if (foot_.roof_m > site_.height_m || under.roof_m > altitude_m_) return {RadioReason::kIndoor};
    if (distance < near_field_m_) return {RadioReason::kNearField};

    double diffraction = 0.0;
    if (worst.intrusion > kNoIntrusion) {
      const double shifted = worst.intrusion - 0.1;
      diffraction = 6.9 + 20 * std::log10(Length(1.0, shifted) + shifted);
    }
    const double bearing = Degrees(std::atan2(east, north));
    const double elevation = Degrees(std::atan2(dz - horizontal * horizontal / kEarthDiameterM, horizontal));
    link.distance_m = distance;
    link.antenna_loss_db = AntennaLossDb(site_, bearing, elevation, [](double offset) { return offset * offset; });
    // P.525-5 eq. (5). EIRP is total channel power in the boresight direction.
    link.fspl_db = 20 * std::log10(4 * kPi * safe_distance / wavelength_m_);
    link.diffraction_db = diffraction;
    if (diffraction > 0) link.obstacle = {worst.building, Shown(worst.fraction * distance), Shown(worst.clearance_m)};
    return {std::nullopt, line_of_sight, eirp_dbm_ - link.fspl_db - link.antenna_loss_db - link.diffraction_db};
  }

  const RadioGrid& grid_;
  const RadioSite& site_;
  double altitude_m_;
  double eirp_dbm_;
  double wavelength_m_;
  double near_field_m_;
  Pixel pixel_;
  RadioGrid::Heights foot_;
  double antenna_m_;
};

// Fraction of a flat interfering spectrum admitted by a rectangular receiver band.
[[nodiscard]] double Overlap(const RadioSite& receiver, const RadioSite& transmitter) {
  const double left =
      std::max(receiver.frequency_mhz - receiver.bandwidth_mhz / 2, transmitter.frequency_mhz - transmitter.bandwidth_mhz / 2);
  const double right =
      std::min(receiver.frequency_mhz + receiver.bandwidth_mhz / 2, transmitter.frequency_mhz + transmitter.bandwidth_mhz / 2);
  return std::max(0.0, right - left) / transmitter.bandwidth_mhz;
}

// The sites that can serve and those that can disturb them, and the best answer for a point.
class Network {
 public:
  explicit Network(const RadioPlan& plan) : settings_(plan.settings) {
    // The aircraft's broadcast is received by all: nothing disturbs it but the noise.
    const bool passive = settings_.service == RadioService::kAdsb;
    std::vector<int> serving;
    for (int i = 0; i < static_cast<int>(plan.sites.size()); ++i) {
      if (plan.sites[static_cast<std::size_t>(i)].service == settings_.service) serving.push_back(i);
    }
    std::vector<int> link_of(plan.sites.size(), -1);
    const auto link = [&](int site) {
      int& place = link_of[static_cast<std::size_t>(site)];
      if (place < 0) {
        place = static_cast<int>(links_.size());
        links_.emplace_back(plan.grid, plan.sites[static_cast<std::size_t>(site)], settings_);
      }
      return place;
    };
    for (const int index : serving) {
      const RadioSite& site = plan.sites[static_cast<std::size_t>(index)];
      Receiver receiver;
      receiver.site = index;
      receiver.link = link(index);
      receiver.noise_mw = kKtbMwHz * site.bandwidth_mhz * 1e6 * Power(10, settings_.noise_figure_db / 10);
      for (int other = 0; !passive && other < static_cast<int>(plan.sites.size()); ++other) {
        const RadioSite& source = plan.sites[static_cast<std::size_t>(other)];
        if (other == index || source.service == RadioService::kAdsb) continue;
        const double share = Overlap(site, source);
        if (share > 0) receiver.disturbers.push_back({link(other), share});
      }
      receivers_.push_back(std::move(receiver));
    }
    budgets_.resize(links_.size());
  }

  // The site with the largest smaller margin against the two thresholds. Site-id order resolves exact ties regardless of
  // placement and edit order. `detail` receives the budget of the serving link.
  [[nodiscard]] RadioCell At(const LonLat& point, std::optional<RadioLink>* detail = nullptr) {
    for (std::size_t i = 0; i < links_.size(); ++i) budgets_[i] = links_[i].At(point);
    const Receiver* best = nullptr;
    double best_margin = -kInfinity;
    double best_sinr = 0.0;
    double best_disturbance = 0.0;
    std::optional<RadioReason> unknown;
    for (const Receiver& receiver : receivers_) {
      const Budget& budget = budgets_[static_cast<std::size_t>(receiver.link)];
      std::optional<RadioReason> gap = budget.unknown;
      double disturbance = 0.0;
      for (const auto& [link, share] : receiver.disturbers) {
        if (gap) break;
        const Budget& other = budgets_[static_cast<std::size_t>(link)];
        gap = other.unknown;
        if (!gap) disturbance += Power(10, other.power_dbm / 10) * share;
      }
      if (gap) {
        if (!unknown) unknown = gap;
        continue;
      }
      const double sinr = budget.power_dbm - Decibel(receiver.noise_mw + disturbance);
      const double margin = std::min(budget.power_dbm - settings_.sensitivity_dbm, sinr - settings_.min_sinr_db);
      if (!best || margin > best_margin) {
        best = &receiver;
        best_margin = margin;
        best_sinr = sinr;
        best_disturbance = disturbance;
      }
    }
    if (receivers_.empty()) return {};
    if (best_margin < 0 && unknown) return {*unknown};
    const double power = budgets_[static_cast<std::size_t>(best->link)].power_dbm;
    RadioCell cell;
    cell.site = best->site;
    cell.rx_dbm = Shown(power);
    cell.sinr_db = Shown(best_sinr);
    cell.line_of_sight = budgets_[static_cast<std::size_t>(best->link)].line_of_sight;
    cell.reason = best_margin >= 0                                          ? RadioReason::kCovered
                  : power < settings_.sensitivity_dbm                       ? RadioReason::kWeakSignal
                  : power - Decibel(best->noise_mw) < settings_.min_sinr_db ? RadioReason::kLowSnr
                                                                            : RadioReason::kInterference;
    if (detail) {
      RadioLink& link = detail->emplace();
      (void)links_[static_cast<std::size_t>(best->link)].InDetail(point, link);
      link.noise_dbm = Shown(Decibel(best->noise_mw));
      if (best_disturbance > 0) link.interference_dbm = Shown(Decibel(best_disturbance));
    }
    return cell;
  }

 private:
  struct Disturber {
    int link{};
    double share{};  // of its power inside the receiver's band
  };
  struct Receiver {
    int site{};
    int link{};
    double noise_mw{};
    std::vector<Disturber> disturbers;
  };

  const RadioSettings& settings_;
  std::vector<SiteLinks> links_;
  std::vector<Receiver> receivers_;
  std::vector<Budget> budgets_;  // of the point just looked at
};

template <typename Cells, typename CellOf>
[[nodiscard]] CoverageSummary Summary(const Cells& cells, CellOf&& cell_of) {
  CoverageSummary summary;
  for (const auto& entry : cells) {
    const RadioCell& cell = cell_of(entry);
    ++summary.total;
    summary.known += cell.Known() ? 1 : 0;
    summary.covered += cell.Covered() ? 1 : 0;
    const auto met = std::find_if(summary.reasons.begin(), summary.reasons.end(),
                                  [&](const auto& reason) { return reason.first == cell.reason; });
    if (met == summary.reasons.end()) {
      summary.reasons.emplace_back(cell.reason, 1);
    } else {
      ++met->second;
    }
  }
  if (summary.known > 0) {
    summary.coverage_pct = foundation::numeric::RoundToDigits(100.0 * summary.covered / summary.known, 2);
  }
  return summary;
}

// Evenly spaced from the first to the last, both exactly.
[[nodiscard]] std::vector<double> Spaced(double first, double last, int count) {
  const double step = (last - first) / (count - 1);
  std::vector<double> values(static_cast<std::size_t>(count));
  for (int i = 0; i < count; ++i) values[static_cast<std::size_t>(i)] = i * step + first;
  values.back() = last;
  return values;
}

}  // namespace

std::string_view NameOf(RadioReason reason) {
  switch (reason) {
    case RadioReason::kCovered:
      return "covered";
    case RadioReason::kWeakSignal:
      return "weak_signal";
    case RadioReason::kLowSnr:
      return "low_snr";
    case RadioReason::kInterference:
      return "interference";
    case RadioReason::kNoSite:
      return "no_site";
    case RadioReason::kUnknownTerrain:
      return "unknown_terrain";
    case RadioReason::kUnknownBuilding:
      return "unknown_building";
    case RadioReason::kIndoor:
      return "indoor";
    case RadioReason::kNearField:
      return "near_field";
  }
  return "";
}

RadioStudy StudyCoverage(const RadioPlan& plan, const std::optional<LonLatBox>& view) {
  RadioStudy study;
  study.bounds = view.value_or(plan.grid.bounds);
  study.rows = std::min(plan.grid.rows, kMaxOutput);
  study.cols = std::min(plan.grid.cols, kMaxOutput);
  Network network(plan);
  const std::vector<double> longitudes = Spaced(study.bounds.west_deg, study.bounds.east_deg, study.cols);
  study.cells.reserve(static_cast<std::size_t>(study.rows) * static_cast<std::size_t>(study.cols));
  for (const double latitude : Spaced(study.bounds.north_deg, study.bounds.south_deg, study.rows)) {
    for (const double longitude : longitudes) study.cells.push_back(network.At({longitude, latitude}));
  }
  study.summary = Summary(study.cells, [](const RadioCell& cell) -> const RadioCell& { return cell; });
  study.route.reserve(plan.route.size());
  for (const RouteSample& sample : plan.route) {
    study.route.push_back({network.At(sample.place), sample.place, Shown(sample.distance_m)});
  }
  if (!study.route.empty()) {
    study.route_summary = Summary(study.route, [](const RouteCell& entry) -> const RadioCell& { return entry.cell; });
  }
  if (plan.probe) {
    RadioProbe& probe = study.probe.emplace();
    probe.place = *plan.probe;
    probe.cell = network.At(*plan.probe, &probe.link);
  }
  return study;
}

}  // namespace aerodt::engine::simulation
