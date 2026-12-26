#include "aerodt/engine/live_twin/aircraft/state_estimation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <iterator>
#include <utility>

#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::live_twin::aircraft {
namespace {

constexpr std::size_t kLongestId = 100;
constexpr std::size_t kLongestName = 120;

}  // namespace

bool IsPlausible(const AircraftObservation& reading) {
  const double numbers[]{reading.latitude_deg, reading.longitude_deg,     reading.altitude_m,   reading.speed_mps,
                         reading.track_deg,    reading.vertical_rate_mps, reading.observed_at_s};
  return std::all_of(std::begin(numbers), std::end(numbers), [](double value) { return std::isfinite(value); }) &&
         -90 <= reading.latitude_deg && reading.latitude_deg <= 90 && -180 <= reading.longitude_deg &&
         reading.longitude_deg <= 180 && -1000 <= reading.altitude_m && reading.altitude_m <= 50000 && reading.speed_mps >= 0;
}

std::optional<AircraftObservation> Checked(AircraftObservation reading) {
  namespace text = foundation::text;
  if (!IsPlausible(reading)) return std::nullopt;
  reading.id = std::string(text::Stripped(reading.id));
  if (reading.id.empty() || text::CharacterCount(reading.id) > kLongestId) return std::nullopt;
  if (reading.name.empty()) reading.name = reading.id;
  std::size_t end = 0;
  for (std::size_t taken = 0; taken < kLongestName && end < reading.name.size(); ++taken) (void)text::NextCharacter(reading.name, end);
  reading.name.resize(end);
  return reading;
}

}  // namespace aerodt::engine::live_twin::aircraft
