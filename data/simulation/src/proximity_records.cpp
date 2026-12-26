#include "aerodt/data/simulation/proximity_records.hpp"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <fstream>
#include <ostream>
#include <string_view>
#include <system_error>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::data::simulation {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::DumpStyle;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;
using Minimum = ProximityReport::Minimum;

constexpr double kEarthDiameterM = 2 * 6371008.8;
constexpr DumpStyle kFileStyle{.ascii_only = false, .compact = true, .allow_nan = false};
constexpr std::size_t kBlock = 1 << 16;  // of text, written at once

[[nodiscard]] double SteadySeconds() {
  return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

[[nodiscard]] Number Difference(Number later, Number earlier) {
  if (later.IsWhole() && earlier.IsWhole()) return Number(later.Whole() - earlier.Whole());
  return Number(later.Real() - earlier.Real());
}

[[nodiscard]] bool OnTheGlobe(const ProximitySample& sample) {
  return std::isfinite(sample.latitude_deg) && std::isfinite(sample.longitude_deg) && std::isfinite(sample.altitude_m) &&
         -90 <= sample.latitude_deg && sample.latitude_deg <= 90 && -180 <= sample.longitude_deg && sample.longitude_deg <= 180;
}

// Nothing when the member is missing or no number.
[[nodiscard]] std::optional<Number> NumberIf(const Json& row, std::string_view name) {
  const Json* const value = row.Find(name);
  return value && value->IsNumber() ? std::optional(value->AsNumber()) : std::nullopt;
}

[[nodiscard]] Json Place(const ProximitySample& sample) {
  return Json::Array({sample.latitude_deg, sample.longitude_deg, sample.altitude_m});
}

[[nodiscard]] Json ToRecord(const Minimum& minimum) {
  return Json::Object({{"distance_m", minimum.distance_m},
                       {"time_s", minimum.time_s},
                       {"horizontal_m", minimum.horizontal_m},
                       {"vertical_m", minimum.vertical_m},
                       {"distance_3d_m", minimum.spatial_m},
                       {"flight_ids", Json::Array({OrNull(minimum.first->flight_id), OrNull(minimum.second->flight_id)})},
                       {"phases", Json::Array({OrNull(minimum.first->phase), OrNull(minimum.second->phase)})},
                       {"positions", Json::Array({Place(*minimum.first), Place(*minimum.second)})}});
}

// One aircraft while the pairs of a moment are walked.
struct Placed {
  const ProximitySample* sample;
  double latitude_rad;
  double longitude_rad;
  double cos_latitude;
  double altitude_m;
  std::uint32_t number;
  // Most aircraft of a moment are in the minimum of some pair, and then in many: one copy for all of them.
  std::shared_ptr<const ProximitySample> kept;

  [[nodiscard]] const std::shared_ptr<const ProximitySample>& Kept() {
    if (!kept) kept = std::make_shared<const ProximitySample>(*sample);
    return kept;
  }
};

}  // namespace

Json ToRecord(const ProximityReport::Pair& pair) {
  const auto& [samples, horizontal, vertical, spatial] = pair;
  return Json::Object({{"aircraft_ids", Json::Array({horizontal.first->aircraft_id, horizontal.second->aircraft_id})},
                       {"samples", samples},
                       {"minimum_horizontal", ToRecord(horizontal)},
                       {"minimum_vertical", ToRecord(vertical)},
                       {"minimum_3d", ToRecord(spatial)}});
}

Json ToRecord(const ProximityReport::FlightWait& wait) {
  return Json::Object({{"aircraft_id", OrNull(wait.aircraft_id)},
                       {"reported_hold_seconds", wait.reported_hold_s},
                       {"last_observed_s", OrNull(wait.last_observed_s)}});
}

Json::Record HeadOf(const ProximityReport& report) {
  return {{"schema_version", 1},
          {"scenario_id", report.scenario_id},
          {"policy", *report.policy},
          {"source", "simulation_state_samples"},
          {"continuous_minimum_guaranteed", false},
          {"distance_method", "spherical_surface_haversine_and_altitude_hypot"},
          {"pair_scope", "aircraft_pairs_with_at_least_one_airborne; each minimum retains flight ids"},
          {"samples", report.samples},
          {"last_sample_s", OrNull(report.last_sample_s)},
          {"max_sample_gap_s", report.max_sample_gap_s},
          {"invalid_states", report.invalid_states}};
}

void WriteReport(const ProximityReport& report, std::ostream& stream) {
  std::string text = Json(HeadOf(report)).Dump(kFileStyle);
  const auto next = [&](bool first) {
    if (!first) text += ',';
    if (text.size() < kBlock) return;
    stream.write(text.data(), static_cast<std::streamsize>(text.size()));
    text.clear();
  };
  text.back() = ',';  // the head goes on
  text += "\"pairs\":[";
  bool first = true;
  for (const ProximityReport::Pair& pair : report.pairs) {
    next(std::exchange(first, false));
    text += ToRecord(pair).Dump(kFileStyle);
  }
  text += "],\"flight_waits\":{";
  first = true;
  for (const auto& [flight_id, wait] : report.flight_waits) {
    next(std::exchange(first, false));
    foundation::records::AppendQuotedText(text, flight_id, kFileStyle.ascii_only);
    text += ':';
    text += ToRecord(wait).Dump(kFileStyle);
  }
  text += "}}";
  stream.write(text.data(), static_cast<std::streamsize>(text.size()));
}

void SaveReport(const ProximityReport& report, const std::filesystem::path& folder) {
  const std::filesystem::path path = folder / "proximity.json";
  const std::filesystem::path temporary = folder / "proximity.tmp";
  const auto check = [&](const std::ofstream& stream) {
    if (!stream)
      throw std::filesystem::filesystem_error("the proximity record cannot be written", temporary,
                                              std::error_code(errno, std::generic_category()));
  };
  {
    std::ofstream stream(temporary, std::ios::binary | std::ios::trunc);
    check(stream);
    WriteReport(report, stream);
    stream.close();
    check(stream);
  }
  std::filesystem::rename(temporary, path);
}

ProximityRecords::ProximityRecords(std::filesystem::path folder, std::string scenario_id, Json policy)
    : folder_(std::move(folder)), last_flush_s_(SteadySeconds()) {
  report_.scenario_id = std::move(scenario_id);
  report_.policy = std::make_shared<const Json>(std::move(policy));
}

ProximityRecords::~ProximityRecords() { WaitForCheckpoint(); }

void ProximityRecords::Observe(Number time_s, std::span<const ProximitySample> aircraft) {
  if (stopped_ || !std::isfinite(time_s) || (report_.last_sample_s && time_s <= *report_.last_sample_s)) return;
  if (report_.last_sample_s) {
    const Number gap = Difference(time_s, *report_.last_sample_s);
    if (gap > report_.max_sample_gap_s) report_.max_sample_gap_s = gap;
  }
  report_.last_sample_s = time_s;
  ++report_.samples;
  Compare(time_s, aircraft);
  if (checkpoint_.valid() && checkpoint_.wait_for(std::chrono::seconds(0)) == std::future_status::ready) FinishCheckpoint();
  if (!checkpoint_.valid() && SteadySeconds() - last_flush_s_ >= kCheckpointEveryS) {
    checkpoint_ = std::async(std::launch::async, [this, report = std::make_shared<const ProximityReport>(report_)]() mutable {
      WriteCheckpoint(std::move(report));
    });
    last_flush_s_ = SteadySeconds();
  }
}

void ProximityRecords::Compare(Number time_s, std::span<const ProximitySample> aircraft) {
  std::vector<Placed> placed;
  placed.reserve(aircraft.size());
  for (const ProximitySample& sample : aircraft) {
    if (!OnTheGlobe(sample) || sample.aircraft_id.empty()) {
      ++report_.invalid_states;
      continue;
    }
    NoteWait(sample.flight_id, sample.aircraft_id, sample.hold_s, time_s);
    // Distance along the surface of a sphere; the one in space adds the difference in height. It is on purpose not called a
    // precise distance between two places on the ellipsoid.
    const double latitude_rad = Radians(sample.latitude_deg);
    placed.push_back({&sample, latitude_rad, Radians(sample.longitude_deg), std::cos(latitude_rad), sample.altitude_m,
                      NumberOf(sample.aircraft_id), nullptr});
  }
  std::stable_sort(placed.begin(), placed.end(),
                   [](const Placed& a, const Placed& b) { return a.sample->aircraft_id < b.sample->aircraft_id; });
  for (std::size_t i = 0; i < placed.size(); ++i) {
    Placed& a = placed[i];
    auto& places = place_of_pair_[a.number];
    if (places.size() < number_of_.size()) places.resize(number_of_.size());
    for (std::size_t j = i + 1; j < placed.size(); ++j) {
      Placed& b = placed[j];
      if (a.number == b.number || !(a.sample->airborne || b.sample->airborne)) continue;
      const double haversine = Power(std::sin((a.latitude_rad - b.latitude_rad) / 2), 2) +
                               a.cos_latitude * b.cos_latitude * Power(std::sin((a.longitude_rad - b.longitude_rad) / 2), 2);
      const double horizontal_m = kEarthDiameterM * std::asin(std::sqrt(MinOf(1, MaxOf(0, haversine))));
      const double vertical_m = std::abs(a.altitude_m - b.altitude_m);
      const double spatial_m = Hypot(horizontal_m, vertical_m);
      std::uint32_t& place = places[b.number];
      const bool is_new = place == 0;
      if (is_new) {
        report_.pairs.emplace_back();
        place = static_cast<std::uint32_t>(report_.pairs.size());
      }
      ProximityReport::Pair& pair = report_.pairs[place - 1];
      ++pair.samples;
      const auto keep = [&](Minimum& minimum, double distance_m) {
        if (is_new || distance_m < minimum.distance_m)
          minimum = {distance_m, time_s, horizontal_m, vertical_m, spatial_m, a.Kept(), b.Kept()};
      };
      keep(pair.horizontal, horizontal_m);
      keep(pair.vertical, vertical_m);
      keep(pair.spatial, spatial_m);
    }
  }
}

std::uint32_t ProximityRecords::NumberOf(const std::string& aircraft_id) {
  const auto [found, is_new] = number_of_.try_emplace(aircraft_id, static_cast<std::uint32_t>(number_of_.size()));
  if (is_new) place_of_pair_.emplace_back();
  return found->second;
}

void ProximityRecords::NoteWait(const std::optional<std::string>& flight_id, const std::optional<std::string>& aircraft_id,
                                std::optional<Number> hold_s, std::optional<Number> time_s) {
  if (!flight_id || flight_id->empty() || !hold_s || !std::isfinite(*hold_s) || *hold_s < 0) return;
  ProximityReport::FlightWait* wait = report_.flight_waits.Find(*flight_id);
  if (!wait) wait = &report_.flight_waits.Set(*flight_id, {aircraft_id, 0, std::nullopt});
  if (*hold_s > wait->reported_hold_s) wait->reported_hold_s = *hold_s;
  wait->last_observed_s = time_s;
}

void ProximityRecords::Event(const Json& row) {
  if (row.TextIf("kind") != "touchdown") return;
  Touchdown(row.TextIf("flight_id"), row.TextIf("aircraft_id"), NumberIf(row, "hold_s"), NumberIf(row, "time_s"));
}

void ProximityRecords::Touchdown(const std::optional<std::string>& flight_id, const std::optional<std::string>& aircraft_id,
                                 std::optional<Number> hold_s, std::optional<Number> time_s) {
  NoteWait(flight_id, aircraft_id, hold_s, time_s);
}

void ProximityRecords::FinishCheckpoint() {
  // `get` empties the future also when it throws: a failed write stays visible, and the next one can be tried.
  if (checkpoint_.valid()) checkpoint_.get();
}

void ProximityRecords::Flush() {
  FinishCheckpoint();
  WriteCheckpoint(std::make_shared<const ProximityReport>(report_));
  last_flush_s_ = SteadySeconds();
}

void ProximityRecords::WriteCheckpoint(std::shared_ptr<const ProximityReport> report) { SaveReport(*report, folder_); }

void ProximityRecords::WaitForCheckpoint() noexcept {
  if (checkpoint_.valid()) checkpoint_.wait();
}

}  // namespace aerodt::data::simulation
