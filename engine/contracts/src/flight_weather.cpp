#include "aerodt/engine/contracts/flight_weather.hpp"

#include <algorithm>
#include <stdexcept>
#include <string>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;

struct Bounds {
  const char* name;
  int low;
  int high;
  double FlightWeather::* value;
};
constexpr std::array<Bounds, 6> kBounds{{{"temperature_c", -45, 50, &FlightWeather::temperature_c},
                                         {"pressure_hpa", 650, 1080, &FlightWeather::pressure_hpa},
                                         {"wind_north_mps", -12, 12, &FlightWeather::wind_north_mps},
                                         {"wind_east_mps", -12, 12, &FlightWeather::wind_east_mps},
                                         {"rain_mm_h", 0, 100, &FlightWeather::rain_mm_h},
                                         {"snow_water_mm_h", 0, 15, &FlightWeather::snow_water_mm_h}}};
constexpr double kStrongestWindMps = 12.0 + 1e-11;

bool HasExactlyTheFields(const Json& record) {
  const Json* version = record.Find("version");
  return version && version->IsInteger() && version->AsInteger() == 1 && record.Size() == kBounds.size() + 1 &&
         std::ranges::all_of(kBounds, [&](const Bounds& bounds) { return record.Contains(bounds.name); });
}

}  // namespace

FlightWeather FlightWeather::FromRecord(const Json& record) {
  if (!HasExactlyTheFields(record)) {
    throw std::invalid_argument("flight_weather: 출발 기상 형식 또는 버전이 맞지 않습니다.");
  }
  FlightWeather weather;
  for (const Bounds& bounds : kBounds) {
    const Json& item = record.At(bounds.name);
    if (!item.IsNumber() || !(bounds.low <= item.AsReal() && item.AsReal() <= bounds.high)) {
      throw std::invalid_argument("flight_weather." + std::string(bounds.name) + ": " + std::to_string(bounds.low) + "~" +
                                  std::to_string(bounds.high) + " 사이의 숫자가 필요합니다.");
    }
    weather.*bounds.value = item.AsReal();
  }
  if (foundation::numeric::Hypot(weather.wind_north_mps, weather.wind_east_mps) > kStrongestWindMps) {
    throw std::invalid_argument("flight_weather: 수평 풍속은 12 m/s 이하여야 합니다.");
  }
  return weather;
}

Json FlightWeather::ToRecord() const {
  Json record = Json::Object({{"version", 1}});
  for (const Bounds& bounds : kBounds) record.Set(bounds.name, this->*bounds.value);
  return record;
}

}  // namespace aerodt::engine::contracts
