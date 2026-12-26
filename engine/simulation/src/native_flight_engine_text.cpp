// The two texts that pass between AerODT and a flight program: what it is asked, and what it answers.

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <system_error>
#include <utility>

#include "aerodt/engine/simulation/native_flight_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::FixedText;
using foundation::numeric::ShortestText;
using foundation::records::Json;

namespace {

// Six digits, as short as they go: 0.004, 1.23457e+06.
std::string SixDigits(double value) {
  std::array<char, 32> text{};
  const auto [end, code] = std::to_chars(text.data(), text.data() + text.size(), value, std::chars_format::general, 6);
  if (code != std::errc{}) throw std::runtime_error("a number does not fit its text");
  return {text.data(), end};
}

}  // namespace

std::string RequestText(const FlightRequest& request, std::span<const RouteGoal> goals) {
  std::string text = "step " + SixDigits(request.step_s) + "\nemit " + SixDigits(request.emit_s) + "\ncapture " +
                     SixDigits(models::kRouteCaptureM) + "\ntimeout " + SixDigits(request.timeout_s);
  if (!std::isfinite(request.initial_yaw_deg)) throw std::invalid_argument("initial_yaw: finite angle required");
  text += "\ninitial_yaw " + SixDigits(request.initial_yaw_deg) + "\nsmooth_flight 1";
  if (request.weather) {
    text += "\nweather_v1";
    for (const double value : request.weather->Values()) text += " " + ShortestText(value);
  }
  if (request.landing_yaw_deg) {
    if (!std::isfinite(*request.landing_yaw_deg)) throw std::invalid_argument("landing_yaw: finite angle required");
    text += "\nlanding_yaw " + SixDigits(*request.landing_yaw_deg);
  }
  for (const RouteGoal& goal : goals) {
    text += "\nwaypoint " + FixedText(goal.place.north_m, 3) + " " + FixedText(goal.place.east_m, 3) + " " +
            FixedText(goal.place.down_m, 3) + " " + FixedText(goal.speed_mps, 3) + (goal.fixed_wing ? " 1 " : " 0 ") +
            FixedText(goal.capture_m, 3);
  }
  return text + "\nrun\n";
}

namespace {

// What stands behind the 16th number of a state came later than the rest of the line: an older program does not say it.
constexpr std::size_t kNumbersOfAState = 16;
constexpr std::size_t kWordsWithSurfaces = 21;

bool EndsLine(char32_t c) {
  return (c >= U'\n' && c <= U'\r') || (c >= 0x1c && c <= 0x1e) || c == 0x85 || c == 0x2028 || c == 0x2029;
}

char32_t Next(std::string_view text, std::size_t& at) {
  if (static_cast<unsigned char>(text[at]) < 0x80) return static_cast<unsigned char>(text[at++]);
  return foundation::text::NextCharacter(text, at);
}

template <typename Visit>
void ForEachLine(std::string_view text, Visit&& visit) {
  std::size_t begin = 0;
  for (std::size_t at = 0; at < text.size();) {
    const std::size_t end = at;
    const char32_t c = Next(text, at);
    if (!EndsLine(c)) continue;
    if (c == U'\r' && at < text.size() && text[at] == '\n') ++at;
    visit(text.substr(begin, end - begin));
    begin = at;
  }
  if (begin < text.size()) visit(text.substr(begin));
}

// The words of a line, as far as they are asked for.
class Words {
 public:
  explicit Words(std::string_view line) : line_(line) {}

  // The next one, or nothing at the end of the line.
  std::string_view Take() {
    std::size_t at = at_;
    while (at < line_.size()) {
      at_ = at;
      if (!foundation::text::IsBlank(Next(line_, at))) break;
      at_ = at;
    }
    const std::size_t begin = at_;
    while (at_ < line_.size()) {
      at = at_;
      if (foundation::text::IsBlank(Next(line_, at))) break;
      at_ = at;
    }
    return line_.substr(begin, at_ - begin);
  }

 private:
  std::string_view line_;
  std::size_t at_{0};
};

std::optional<double> NumberIn(std::string_view word) {
  double value = 0.0;
  const auto [end, code] = std::from_chars(word.data(), word.data() + word.size(), value);
  if (code == std::errc{} && end == word.data() + word.size() && std::isfinite(value)) return value;
  return foundation::records::RealFromText(word);  // "+3", "1_0", "nan"
}

double RequireNumber(std::string_view word) {
  if (const auto value = NumberIn(word)) return *value;
  throw std::invalid_argument("could not convert string to float: " + foundation::text::Quoted(word));
}

std::int64_t RequireWhole(std::string_view word) {
  if (const auto value = foundation::text::WholeNumberIn(word)) return *value;
  throw std::invalid_argument("invalid literal for int() with base 10: " + foundation::text::Quoted(word));
}

std::int64_t Truncated(double value) {
  if (std::isnan(value)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(value)) throw std::overflow_error("cannot convert float infinity to integer");
  constexpr double kBeyond = 9223372036854775808.0;  // 2^63
  if (value >= kBeyond) return std::numeric_limits<std::int64_t>::max();
  if (value < -kBeyond) return std::numeric_limits<std::int64_t>::min();
  return static_cast<std::int64_t>(value);
}

// t north east down vn ve vd yaw pitch roll tilt wing speed grounded goal [rotor [four control surfaces]]
std::optional<FlownState> StateIn(Words& words) {
  std::array<std::string_view, kWordsWithSurfaces - 1> said;
  std::size_t count = 0;
  while (count < said.size() && !(said[count] = words.Take()).empty()) ++count;
  if (count < kNumbersOfAState - 1) return std::nullopt;
  std::array<double, kNumbersOfAState> numbers{};
  for (std::size_t i = 0; i < std::min(count, kNumbersOfAState); ++i) {
    const auto number = NumberIn(said[i]);
    if (!number) return std::nullopt;
    numbers[i] = *number;
  }
  FlownState state{.time_s = numbers[0],
                   .place = {.north_m = numbers[1], .east_m = numbers[2], .down_m = numbers[3]},
                   .yaw_deg = numbers[7],
                   .pitch_deg = numbers[8],
                   .roll_deg = numbers[9],
                   .tilt_deg = numbers[10],
                   .wing_share = numbers[11],
                   .speed_mps = numbers[12],
                   .grounded = numbers[13] >= 0.5,
                   .goal = Truncated(numbers[14])};
  if (count >= kNumbersOfAState) state.rotor_radps = numbers[15];
  if (count == said.size()) {
    std::array<double, 4>& surfaces = state.control_surface_deg.emplace();
    for (std::size_t i = 0; i < surfaces.size(); ++i) surfaces[i] = RequireNumber(said[kNumbersOfAState + i]);
  }
  return state;
}

}  // namespace

FlownRoute ReadAnswer(std::string_view text, const ObservationCheck& check) {
  FlownRoute route;
  if (text.starts_with("weather_v1 ")) {
    Words words(text.substr(0, text.find('\n')));
    words.Take();
    route.departure_density_kgpm3 = RequireNumber(words.Take());
  }
  ForEachLine(text, [&](std::string_view line) {
    Words words(line);
    const std::string_view kind = words.Take();
    if (kind == "state") {
      if (auto state = StateIn(words)) route.states.push_back(*std::move(state));
    } else if (kind == "actuators" && !route.states.empty()) {
      const std::size_t space = line.find(' ');
      if (space == std::string_view::npos) throw std::out_of_range("list index out of range");
      auto measured = std::make_shared<const Json>(Json::Parse(line.substr(space + 1)));
      check(*measured);
      route.states.back().actuators = std::move(measured);
    } else if (kind == "done") {
      const std::array<std::string_view, 3> said{words.Take(), words.Take(), words.Take()};
      if (said.back().empty()) return;
      route.ending = FlownRoute::Ending{
          .reached = RequireWhole(said[0]), .total = RequireWhole(said[1]), .elapsed_s = RequireNumber(said[2])};
    } else if (kind == "error") {
      std::string reason;
      for (std::string_view word = words.Take(); !word.empty(); word = words.Take()) {
        if (!reason.empty()) reason += ' ';
        reason += word;
      }
      route.problem = reason.empty() ? "the flight runner reported a failure" : reason;
    }
  });
  return route;
}

void RequireFlight(const FlownRoute& flown, bool weather_asked) {
  if (flown.problem) throw std::invalid_argument("engine: " + *flown.problem);
  if (weather_asked && !flown.departure_density_kgpm3) {
    throw std::invalid_argument("flight_weather: 출발 기상을 지원하는 비행 엔진을 다시 빌드하세요.");
  }
  if (flown.states.empty() || !flown.ending) throw std::invalid_argument("engine: the native flight runner produced no states");
}

}  // namespace aerodt::engine::simulation
