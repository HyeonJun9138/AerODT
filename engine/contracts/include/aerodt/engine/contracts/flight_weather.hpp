#pragma once

// The weather at the station a flight leaves from, version 1. No live data and no state of a flight that changes.
//
// The order of the fields is also the order of the six numbers the flight libraries take. 20261213_uam_flight_weather.md has
// the frames, the water equivalent of snow and the bounds.

#include <array>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

struct FlightWeather {
  double temperature_c{};
  double pressure_hpa{};
  double wind_north_mps{};  // where the air moves to
  double wind_east_mps{};
  double rain_mm_h{};
  double snow_water_mm_h{};

  // The complete sample `{"version": 1, ...}` with exactly these fields, each within its bounds and the wind at most
  // 12 m/s. Throws std::invalid_argument with the text for the user.
  [[nodiscard]] static FlightWeather FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] std::array<double, 6> Values() const {
    return {temperature_c, pressure_hpa, wind_north_mps, wind_east_mps, rain_mm_h, snow_water_mm_h};
  }
  friend bool operator==(const FlightWeather&, const FlightWeather&) = default;
};

}  // namespace aerodt::engine::contracts
