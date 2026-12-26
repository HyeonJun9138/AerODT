// Reading what the page sends for a radio study: an area, its sites, the conditions, a probe and a route.
//
// Every number has its limits, which also bound the work of a study. The page shows the text of the first refusal.
#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>

#include "aerodt/engine/simulation/radio_coverage.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::geodesy::LonLat;
using foundation::geodesy::LonLatBox;
using foundation::records::Json;

constexpr int kMaxGrid = 128;
constexpr std::size_t kMaxSites = 16;
constexpr std::size_t kMaxWaypoints = 128;
constexpr std::size_t kMaxRouteSamples = 2048;
constexpr std::size_t kMaxIdLetters = 80;

constexpr std::array<RadioService, 4> kServices{RadioService::kVhf, RadioService::kLte, RadioService::kNr, RadioService::kAdsb};

// A limit as a refusal names it: six digits, no zeros behind them.
[[nodiscard]] std::string LimitText(double value) {
  std::array<char, 32> buffer{};
  const auto [end, code] = std::to_chars(buffer.data(), buffer.data() + buffer.size(), value, std::chars_format::general, 6);
  if (code != std::errc{}) throw std::runtime_error("a limit does not fit its text");
  return {buffer.data(), end};
}

[[noreturn]] void Refuse(std::string_view field, const std::string& reason) {
  throw std::invalid_argument(std::string(field) + ": " + reason);
}

// A member that is not there counts as null.
[[nodiscard]] const Json& Member(const Json& record, std::string_view key) {
  static const Json kNothing;
  const Json* const value = record.Find(key);
  return value ? *value : kNothing;
}

[[nodiscard]] double Number(const Json& value, std::string_view field, double low, double high) {
  if (value.IsNumber()) {
    const double number = value.AsReal();
    if (low <= number && number <= high) return number;
  }
  Refuse(field, "finite number between " + LimitText(low) + " and " + LimitText(high) + " required");
}

[[nodiscard]] const Json::List& Sequence(const Json& value, std::string_view field, std::size_t low, std::size_t high) {
  if (value.IsList()) {
    const Json::List& entries = value.AsList();
    if (low <= entries.size() && entries.size() <= high) return entries;
  }
  Refuse(field, "expected " + std::to_string(low) + " to " + std::to_string(high) + " entries");
}

[[nodiscard]] LonLat Position(const LonLatBox& bounds, const Json& lon, const Json& lat, std::string_view field) {
  const double longitude = Number(lon, field, bounds.west_deg, bounds.east_deg);
  return {longitude, Number(lat, field, bounds.south_deg, bounds.north_deg)};
}

[[nodiscard]] LonLat Position(const LonLatBox& bounds, const Json& place, std::string_view field) {
  const Json::List& pair = Sequence(place, field, 2, 2);
  return Position(bounds, pair[0], pair[1], field);
}

[[nodiscard]] std::optional<RadioService> ServiceNamed(const Json& name) {
  if (name.IsText()) {
    for (const RadioService service : kServices) {
      if (NameOf(service) == name.AsText()) return service;
    }
  }
  return std::nullopt;
}

// Unicode white space.
[[nodiscard]] bool IsBlank(char32_t letter) {
  return letter == ' ' || (letter >= 0x09 && letter <= 0x0D) || (letter >= 0x1C && letter <= 0x1F) || letter == 0x85 ||
         letter == 0xA0 || letter == 0x1680 || (letter >= 0x2000 && letter <= 0x200A) || letter == 0x2028 || letter == 0x2029 ||
         letter == 0x202F || letter == 0x205F || letter == 0x3000;
}

// Letters of a UTF-8 text without the white space round it.
[[nodiscard]] std::size_t LettersWithin(std::string_view text) {
  std::size_t letters = 0;  // up to the last one that is not blank
  std::size_t passed = 0;
  for (std::size_t at = 0; at < text.size();) {
    const auto lead = static_cast<unsigned char>(text[at]);
    const std::size_t length = lead < 0xC0 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    char32_t letter = length == 1 ? lead : lead & (0x7Fu >> length);
    for (std::size_t next = at + 1; next < std::min(at + length, text.size()); ++next) {
      letter = (letter << 6) | (static_cast<unsigned char>(text[next]) & 0x3Fu);
    }
    at += length;
    if (IsBlank(letter)) {
      passed += letters > 0 ? 1 : 0;
    } else {
      letters += passed + 1;
      passed = 0;
    }
  }
  return letters;
}

[[nodiscard]] std::vector<double> Layer(const Json& area, std::string_view key, std::size_t nodes, double low, double high) {
  std::vector<double> heights;
  heights.reserve(nodes);
  for (const Json& value : Sequence(Member(area, key), key, nodes, nodes)) {
    heights.push_back(value.IsNull() ? std::numeric_limits<double>::quiet_NaN() : Number(value, key, low, high));
  }
  return heights;
}

// Places along the route no farther apart than the nodes of the grid.
[[nodiscard]] std::vector<RouteSample> Route(const RadioGrid& grid, const Json& route) {
  std::vector<LonLat> points;
  for (const Json& point : Sequence(route, "route", 0, kMaxWaypoints)) {
    points.push_back(Position(grid.bounds, point, "route position"));
  }
  if (points.empty()) return {};
  std::vector<RouteSample> samples{{points.front(), 0.0}};
  for (std::size_t leg = 1; leg < points.size(); ++leg) {
    const LonLat& from = points[leg - 1];
    const LonLat& to = points[leg];
    const double dx = to.longitude_deg - from.longitude_deg;
    const double dy = to.latitude_deg - from.latitude_deg;
    if (dx == 0 && dy == 0) continue;
    const double cells = std::max(std::fabs(dx / grid.column_deg), std::fabs(dy / grid.row_deg));
    const auto count = std::max(std::int64_t{1}, foundation::numeric::CeilToInteger(cells - 1e-9));
    if (samples.size() + static_cast<std::size_t>(count) > kMaxRouteSamples) {
      Refuse("route", "at most " + std::to_string(kMaxRouteSamples) + " interpolated samples");
    }
    const double length = foundation::numeric::Hypot(dx * grid.east_scale, dy * grid.north_scale);
    const double start = samples.back().distance_m;
    const auto whole = static_cast<double>(count);
    for (std::int64_t step = 1; step < count; ++step) {
      const auto k = static_cast<double>(step);
      samples.push_back(
          {{from.longitude_deg + dx * k / whole, from.latitude_deg + dy * k / whole}, start + length * k / whole});
    }
    samples.push_back({to, start + length});
  }
  return samples;
}

}  // namespace

std::string_view NameOf(RadioService service) {
  switch (service) {
    case RadioService::kVhf:
      return "vhf";
    case RadioService::kLte:
      return "lte";
    case RadioService::kNr:
      return "nr";
    case RadioService::kAdsb:
      return "adsb";
  }
  return "";
}

RadioGrid ReadRadioGrid(const Json& area) {
  if (!area.IsRecord()) Refuse("area", "object required");
  RadioGrid grid;
  const Json::List& sides = Sequence(Member(area, "bounds"), "bounds", 4, 4);
  grid.bounds.west_deg = Number(sides[0], "bounds", -180, 180);
  grid.bounds.south_deg = Number(sides[1], "bounds", -85, 85);
  grid.bounds.east_deg = Number(sides[2], "bounds", -180, 180);
  grid.bounds.north_deg = Number(sides[3], "bounds", -85, 85);
  const double width = grid.bounds.east_deg - grid.bounds.west_deg;
  const double height = grid.bounds.north_deg - grid.bounds.south_deg;
  using foundation::numeric::Radians;
  grid.north_scale = Radians(1) * kRadioEarthM;
  grid.east_scale = grid.north_scale * std::cos(Radians((grid.bounds.south_deg + grid.bounds.north_deg) / 2));
  const double width_m = width * grid.east_scale;
  const double height_m = height * grid.north_scale;
  if (width <= 0 || height <= 0 || width > 2 || !(1 <= width_m && width_m <= 100'000) ||
      !(1 <= height_m && height_m <= 100'000)) {
    Refuse("bounds", "local rectangle with sides 1 m to 100 km required");
  }
  const auto nodes = [&](std::string_view key) {
    const Json& count = Member(area, key);
    if (count.IsInteger() && 2 <= count.AsInteger() && count.AsInteger() <= kMaxGrid)
      return static_cast<int>(count.AsInteger());
    Refuse("rows/cols", "integer between 2 and " + std::to_string(kMaxGrid) + " required");
  };
  grid.rows = nodes("rows");
  grid.cols = nodes("cols");
  grid.column_deg = width / (grid.cols - 1);
  grid.row_deg = height / (grid.rows - 1);
  const auto size = static_cast<std::size_t>(grid.rows) * static_cast<std::size_t>(grid.cols);
  grid.terrain_m = Layer(area, "terrain_m", size, -1500, 11000);
  grid.building_m = Layer(area, "building_m", size, 0, 2500);
  return grid;
}

std::vector<RadioSite> ReadRadioSites(const RadioGrid& grid, const Json& sites) {
  static const Json kStraight(0);
  static const Json kAllRound(360);
  static const Json kAllHeights(180);
  const auto member_or = [](const Json& record, std::string_view key, const Json& otherwise) -> const Json& {
    const Json* const value = record.Find(key);
    return value ? *value : otherwise;
  };
  std::vector<RadioSite> read;
  for (const Json& entry : Sequence(sites, "sites", 0, kMaxSites)) {
    if (!entry.IsRecord()) Refuse("sites", "site object required");
    RadioSite site;
    const Json& id = Member(entry, "id");
    if (id.IsText()) site.id = id.AsText();
    const std::size_t letters = LettersWithin(site.id);
    const bool taken = std::any_of(read.begin(), read.end(), [&](const RadioSite& other) { return other.id == site.id; });
    if (letters < 1 || letters > kMaxIdLetters || taken) Refuse("site.id", "short unique site identifier required");
    const auto service = ServiceNamed(member_or(entry, "service", Member(entry, "preset")));
    if (!service) Refuse("site.service", "expected vhf, lte, nr or adsb");
    site.service = *service;
    site.place = Position(grid.bounds, Member(entry, "lon"), Member(entry, "lat"), "site position");
    site.frequency_mhz = Number(Member(entry, "frequency_mhz"), "frequency_mhz", 30, 100000);
    site.bandwidth_mhz = Number(Member(entry, "bandwidth_mhz"), "bandwidth_mhz", .001, 1000);
    if (site.bandwidth_mhz / 2 >= site.frequency_mhz || (*service == RadioService::kAdsb && site.frequency_mhz != 1090)) {
      Refuse("frequency_mhz", "band must be positive and 1090ES uses 1090 MHz");
    }
    if (*service != RadioService::kAdsb) site.eirp_dbm = Number(Member(entry, "eirp_dbm"), "eirp_dbm", -100, 100);
    site.height_m = Number(Member(entry, "height_m"), "height_m", .1, 1000);
    site.azimuth_deg = Number(member_or(entry, "azimuth_deg", kStraight), "azimuth_deg", 0, 360);
    site.tilt_deg = Number(member_or(entry, "tilt_deg", kStraight), "tilt_deg", -90, 90);
    site.h_beam_deg = Number(member_or(entry, "h_beam_deg", kAllRound), "h_beam_deg", 1, 360);
    site.v_beam_deg = Number(member_or(entry, "v_beam_deg", kAllHeights), "v_beam_deg", 1, 180);
    read.push_back(std::move(site));
  }
  std::sort(read.begin(), read.end(), [](const RadioSite& a, const RadioSite& b) { return a.id < b.id; });
  return read;
}

RadioPlan ReadRadioPlan(const Json& area, const Json& sites, const Json& settings) {
  const auto service = settings.IsRecord() ? ServiceNamed(Member(settings, "service")) : std::nullopt;
  if (!service) Refuse("settings.service", "expected vhf, lte, nr or adsb");
  RadioPlan plan{ReadRadioGrid(area), {}, {}, {}, {}};
  plan.settings.service = *service;
  const auto read = [&](std::string_view key, double& value, double low, double high) {
    if (const Json* const given = settings.Find(key)) value = Number(*given, key, low, high);
  };
  read("altitude_m", plan.settings.altitude_m, 0, 10000);
  read("sensitivity_dbm", plan.settings.sensitivity_dbm, -200, 0);
  read("min_sinr_db", plan.settings.min_sinr_db, -40, 100);
  read("noise_figure_db", plan.settings.noise_figure_db, 0, 40);
  read("aircraft_eirp_dbm", plan.settings.aircraft_eirp_dbm, -100, 100);
  if (const Json& probe = Member(settings, "probe"); !probe.IsNull()) plan.probe = Position(plan.grid.bounds, probe, "probe");
  plan.sites = ReadRadioSites(plan.grid, sites);
  if (const Json* const route = settings.Find("route")) plan.route = Route(plan.grid, *route);
  return plan;
}

LonLatBox ReadRadioView(const RadioGrid& grid, const Json& bounds) {
  const Json::List& sides = Sequence(bounds, "view_bounds", 4, 4);
  const LonLat low = Position(grid.bounds, sides[0], sides[1], "view_bounds SW");
  const LonLat high = Position(grid.bounds, sides[2], sides[3], "view_bounds NE");
  if (low.longitude_deg >= high.longitude_deg || low.latitude_deg >= high.latitude_deg) {
    Refuse("view_bounds", "positive width and height required");
  }
  return {low.longitude_deg, low.latitude_deg, high.longitude_deg, high.latitude_deg};
}

}  // namespace aerodt::engine::simulation
