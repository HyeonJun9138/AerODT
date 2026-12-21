#pragma once
#include "digital_twin/model_library/packages/vehicles/air/front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"

// One factory, using the same base + calibrated overlays as the operational DLL.
inline aerodt::digital_twin::runtime::UamRuntimeConfig MakeKp2aResearchConfig() {
  auto c = aerodt::digital_twin::runtime::LoadAeroDTAirTaxiRuntimeConfig();
  ApplyFrontTiltrotorOperationalConfig(c);
  return c;
}
