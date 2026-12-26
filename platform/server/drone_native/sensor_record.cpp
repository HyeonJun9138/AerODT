#include "aerodt/platform/drone_native/sensor_record.hpp"

#include <cstddef>
#include <cstdint>
#include <utility>

namespace aerodt::platform::drone_native {
namespace {

using foundation::records::Json;

Json Whole(std::uint64_t value) { return Json(static_cast<std::int64_t>(value)); }

template <std::size_t kCount>
Json Numbers(const std::array<double, kCount>& values) {
  return Json(Json::List(values.begin(), values.end()));
}

}  // namespace

void WriteSensors(foundation::records::RecordWriter& record, const ImuObservation& imu, const GpsObservation& gps,
                  const BarometerObservation& barometer, const MagnetometerObservation& magnetometer,
                  const RangeObservation& rangefinder) {
  const auto sensors = record.Open("sensors");
  const auto write = [&sensors](const char* name, std::uint64_t sequence, double time_s, auto&& rest) {
    if (sequence == 0) {
      sensors->Set(name, Json());
      return;
    }
    const auto reading = sensors->Open(name);
    reading->Set("sequence", Whole(sequence));
    reading->Set("time_s", time_s);
    rest(*reading);
  };
  write("imu", imu.sequence, imu.time_s, [&](foundation::records::RecordWriter& reading) {
    reading.Set("orientation_wxyz", Numbers(imu.orientation_wxyz));
    reading.Set("angular_velocity_radps", Numbers(imu.angular_velocity_radps));
    reading.Set("specific_force_mps2", Numbers(imu.specific_force_mps2));
  });
  write("gps", gps.sequence, gps.time_s, [&](foundation::records::RecordWriter& reading) {
    reading.Set("latitude_deg", gps.latitude_deg);
    reading.Set("longitude_deg", gps.longitude_deg);
    reading.Set("altitude_m", gps.altitude_m);
    reading.Set("velocity_ned_mps", Numbers(gps.velocity_ned_mps));
    reading.Set("has_3d_fix", gps.has_3d_fix != 0);
  });
  write("barometer", barometer.sequence, barometer.time_s, [&](foundation::records::RecordWriter& reading) {
    reading.Set("pressure_pa", barometer.pressure_pa);
    reading.Set("altitude_m", barometer.altitude_m);
  });
  write("magnetometer", magnetometer.sequence, magnetometer.time_s, [&](foundation::records::RecordWriter& reading) {
    reading.Set("heading_deg", magnetometer.heading_deg);
    reading.Set("field_body_ut", Numbers(magnetometer.field_body_ut));
  });
  write("rangefinder", rangefinder.sequence, rangefinder.time_s, [&](foundation::records::RecordWriter& reading) {
    const bool valid = rangefinder.valid != 0;
    reading.Set("distance_m", valid ? Json(rangefinder.distance_m) : Json());
    reading.Set("valid", valid);
  });
}

}  // namespace aerodt::platform::drone_native
