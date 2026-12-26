#pragma once
#include "models/packages/vehicles/air/front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"

// One factory, using the same base + calibrated overlays as the operational DLL.
inline aerodt::engine::runtime::UamRuntimeConfig MakeKp2aResearchConfig() {
  auto c = aerodt::engine::runtime::LoadAeroDTAirTaxiRuntimeConfig();
  ApplyFrontTiltrotorOperationalConfig(c);
  return c;
}
