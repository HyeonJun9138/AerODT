#pragma once
#include <stdexcept>
#include "aerodt/digital_twin/runtime/uam_runtime_config.hpp"
#if defined(AERODT_MODEL_front_tiltrotor_operational)
#include "digital_twin/model_library/packages/vehicles/air/front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"
#elif defined(AERODT_MODEL_front_tiltrotor)
#include "digital_twin/model_library/packages/vehicles/air/front_tiltrotor_uam/0.1.0/front_tiltrotor_config.hpp"
#elif defined(AERODT_MODEL_representative1600_h2)
#include "digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/representative1600_v77/representative_config_v77.hpp"
#elif defined(AERODT_MODEL_conventional1600)
#include "digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0/conventional1600_config.hpp"
#elif defined(AERODT_MODEL_joby_tiltrotor)
#include "digital_twin/model_library/packages/vehicles/air/joby_tiltrotor_uam/0.1.0/joby_tiltrotor_config.hpp"
#elif defined(AERODT_MODEL_amvlab_tiltrotor)
#include "digital_twin/model_library/packages/vehicles/air/amvlab_tiltrotor_uam/0.1.0/amvlab_tiltrotor_config.hpp"
#elif defined(AERODT_MODEL_kp2a_tiltrotor)
#include "digital_twin/model_library/packages/vehicles/air/kp2a_tiltrotor_uam/0.1.0/kp2a_tiltrotor_config.hpp"
#endif

inline void ApplySelectedVehicleConfig(aerodt::digital_twin::runtime::UamRuntimeConfig& c) {
#if defined(AERODT_MODEL_front_tiltrotor_operational)
  ApplyFrontTiltrotorOperationalConfig(c);
#elif defined(AERODT_MODEL_front_tiltrotor)
  ApplyFrontTiltrotorConfig(c);
#elif defined(AERODT_MODEL_representative1600_h2)
  ApplyRepresentativeConfig(c);
#elif defined(AERODT_MODEL_conventional1600)
  ApplyConventional1600Config(c);
#elif defined(AERODT_MODEL_joby_tiltrotor)
  ApplyJobyTiltrotorConfig(c);
#elif defined(AERODT_MODEL_amvlab_tiltrotor)
  ApplyAmvlabTiltrotorConfig(c);
#elif defined(AERODT_MODEL_kp2a_tiltrotor)
  ApplyKp2aTiltrotorConfig(c);
#else
  (void)c; // Explicit legacy targets retain the original 10 kg model.
#endif
}

// Shared versioned input for the single-flight CLI and both C ABI extensions.
// The legacy constructors do not call this function.
inline aerodt::digital_twin::simulation::aerodynamics::FlightWeather
ReadFlightWeatherV1(const double* values, int count) {
  if (!values || count != 6)
    throw std::invalid_argument("weather_v1 requires six station values");
  aerodt::digital_twin::simulation::aerodynamics::FlightWeather station{
      .temperature_c = values[0], .pressure_hpa = values[1],
      .wind_north_mps = values[2], .wind_east_mps = values[3],
      .rain_mm_h = values[4], .snow_water_mm_h = values[5]};
  (void)station.AtHeight(0);
  return station;
}
