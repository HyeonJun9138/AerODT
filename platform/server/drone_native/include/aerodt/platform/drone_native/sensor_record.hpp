#pragma once

#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/platform/drone_native/civil_instruments.hpp"

namespace aerodt::platform::drone_native {

// The latest readings as the member `sensors` of what an aircraft reports. An instrument that has not read yet is null, and a
// rangefinder that sees no ground has no distance.
void WriteSensors(foundation::records::RecordWriter& record, const ImuObservation& imu, const GpsObservation& gps,
                  const BarometerObservation& barometer, const MagnetometerObservation& magnetometer,
                  const RangeObservation& rangefinder);

}  // namespace aerodt::platform::drone_native
