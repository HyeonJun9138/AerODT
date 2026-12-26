// The text a runner reads and writes: the request of a flight and the line of a state.

#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/solutions/aam/mission/vdt_route_runner.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::Power;

constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";

[[nodiscard]] std::vector<std::string_view> WordsOf(std::string_view line) {
  std::vector<std::string_view> words;
  std::size_t start = 0, next = 0;
  while (next < line.size()) {
    const std::size_t end = next;
    if (!foundation::text::IsBlank(foundation::text::NextCharacter(line, next))) continue;
    if (end > start) words.push_back(line.substr(start, end - start));
    start = next;
  }
  if (line.size() > start) words.push_back(line.substr(start));
  return words;
}

[[nodiscard]] RouteWaypoint WaypointOf(const std::vector<double>& numbers) {
  const double speed = numbers[3], on_the_wing = numbers[4], capture = numbers[5];
  if (speed <= 0 || capture <= 0 || (on_the_wing != 0.0 && on_the_wing != 1.0))
    throw std::invalid_argument("waypoint speed, capture and fixed_wing must be valid");
  return {.position_ned_m = {numbers[0], numbers[1], numbers[2]},
          .speed_mps = speed,
          .fixed_wing = on_the_wing != 0.0,
          .capture_m = capture};
}

}  // namespace

bool RouteOptionsReader::Take(std::string_view line) {
  if (at_first_line_) {
    while (line.starts_with(kByteOrderMark)) line.remove_prefix(kByteOrderMark.size());
    at_first_line_ = false;
  }
  const std::vector<std::string_view> words = WordsOf(line);
  if (words.empty() || words.front().starts_with('#')) return true;
  const std::string keyword(words.front());
  if (keyword == "run") return false;

  std::vector<double> numbers;
  for (std::size_t i = 1; i < words.size(); ++i) {
    const std::optional<double> number = foundation::records::RealFromText(words[i]);
    if (!number) throw std::invalid_argument(keyword + " needs numbers");
    numbers.push_back(*number);
  }
  if (!std::all_of(numbers.begin(), numbers.end(), [](double number) { return std::isfinite(number); }))
    throw std::invalid_argument(keyword + " must be finite");

  // The VDT plant keeps its own 4 ms step and always flies bounded guidance.
  if (keyword == "step" || keyword == "smooth_flight") return true;
  if (keyword == "emit" && numbers.size() == 1) {
    options_.emit_s = numbers[0];
  } else if (keyword == "capture" && numbers.size() == 1) {
    options_.capture_m = numbers[0];
  } else if (keyword == "timeout" && numbers.size() == 1) {
    options_.timeout_s = numbers[0];
  } else if (keyword == "initial_yaw" && numbers.size() == 1) {
    options_.initial_yaw_deg = numbers[0];
  } else if (keyword == "landing_yaw" && numbers.size() == 1) {
    options_.landing_yaw_deg = numbers[0];
  } else if (keyword == "weather_v1" && numbers.size() == 6) {
    options_.weather = FlightWeather{.temperature_c = numbers[0],
                                     .pressure_hpa = numbers[1],
                                     .wind_north_mps = numbers[2],
                                     .wind_east_mps = numbers[3],
                                     .rain_mm_h = numbers[4],
                                     .snow_water_mm_h = numbers[5]};
  } else if (keyword == "waypoint" && numbers.size() == 6) {
    options_.waypoints.push_back(WaypointOf(numbers));
  } else {
    throw std::invalid_argument("unexpected input: " + keyword);
  }
  return true;
}

const RouteOptions& RouteOptionsReader::Finish() const {
  if (options_.waypoints.empty()) throw std::invalid_argument("no waypoints");
  return options_;
}

std::string StateLine(const RouteSample& sample, const RouteAirframe& airframe, std::size_t waypoint) {
  const double down_mps = -sample.climb_mps;
  const double tilt_deg = foundation::numeric::Sum(airframe.tilt_from_vertical_deg) / 2.0;
  const double speed_mps = std::sqrt(Power(sample.north_mps, 2) + Power(sample.east_mps, 2) + down_mps * down_mps);
  const double rotor_radps =
      foundation::numeric::Sum(airframe.rotors_rpm) / airframe.rotors_rpm.size() * foundation::numeric::kPi / 30.0;
  std::string line = "state";
  for (const double value : {sample.time_s, sample.north_m, sample.east_m, -sample.up_m, sample.north_mps, sample.east_mps,
                             down_mps, std::remainder(sample.heading_deg, 360.0), airframe.pitch_deg, airframe.roll_deg,
                             tilt_deg, foundation::numeric::ClampOf(tilt_deg / 90.0, 0.0, 1.0), speed_mps})
    line += ' ' + foundation::numeric::FixedText(value, 4);
  line += (sample.grounded ? " 1 " : " 0 ") + std::to_string(waypoint) + ' ' + foundation::numeric::FixedText(rotor_radps, 4);
  return line;
}

}  // namespace aerodt::solutions::aam::mission
