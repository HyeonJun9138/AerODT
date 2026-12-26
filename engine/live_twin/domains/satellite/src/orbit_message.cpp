// The units of an element set and its epoch, as python-sgp4 2.27 reads them (sgp4/omm.py, Copyright © 2012–2016 Brandon
// Rhodes, MIT licence: the notice is in sgp4_orbit.cpp).

#include "aerodt/engine/live_twin/satellite/orbit_message.hpp"

#include <chrono>
#include <cstddef>
#include <cstdint>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::satellite {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::Radians;

// `count` digits from `text` at `at`; below zero when one of them is not a digit.
[[nodiscard]] int Digits(std::string_view text, std::size_t at, std::size_t count) {
  int value = 0;
  for (const char letter : text.substr(at, count)) {
    if (letter < '0' || letter > '9') return -1;
    value = value * 10 + (letter - '0');
  }
  return value;
}

}  // namespace

MeanElements OrbitMessage::Elements() const {
  MeanElements elements;
  elements.epoch_days = epoch_days;
  elements.bstar = bstar;
  elements.eccentricity = eccentricity;
  elements.argument_of_perigee_rad = Radians(argument_of_perigee_deg);
  elements.inclination_rad = Radians(inclination_deg);
  elements.mean_anomaly_rad = Radians(mean_anomaly_deg);
  elements.mean_motion_rad_min = mean_motion_rev_day / 720.0 * kPi;
  elements.ascending_node_rad = Radians(ascending_node_deg);
  return elements;
}

std::optional<double> EpochDays(std::string_view text) {
  constexpr std::string_view kPattern = "0000-00-00T00:00:00.";
  if (text.size() <= kPattern.size() || text.size() > kPattern.size() + 6) return std::nullopt;
  for (std::size_t at = 0; at < kPattern.size(); ++at) {
    if (kPattern[at] != '0' && text[at] != kPattern[at]) return std::nullopt;
  }
  const std::size_t decimals = text.size() - kPattern.size();
  const int year = Digits(text, 0, 4);
  const int month = Digits(text, 5, 2);
  const int day = Digits(text, 8, 2);
  const int hour = Digits(text, 11, 2);
  const int minute = Digits(text, 14, 2);
  const int second = Digits(text, 17, 2);
  int microsecond = Digits(text, kPattern.size(), decimals);
  // 2^53 microseconds reach 285 years either way.
  if (year < 1700 || year > 2200 || month < 0 || day < 0 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 ||
      second > 59 || microsecond < 0) {
    return std::nullopt;
  }
  for (std::size_t digit = decimals; digit < 6; ++digit) microsecond *= 10;
  using namespace std::chrono;
  const year_month_day date{std::chrono::year{year}, std::chrono::month{static_cast<unsigned>(month)},
                            std::chrono::day{static_cast<unsigned>(day)}};
  if (!date.ok()) return std::nullopt;
  const std::int64_t days = (sys_days{date} - sys_days{1949y / December / 31}).count();
  const std::int64_t seconds = ((days * 24 + hour) * 60 + minute) * 60 + second;
  return static_cast<double>(seconds * 1000000 + microsecond) / 1e6 / 86400.0;
}

}  // namespace aerodt::engine::live_twin::satellite
