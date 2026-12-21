#include <algorithm>
#include "aerodt/digital_twin/simulation/actuation/rotor_speed.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/attitude_tracking.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/bounded_wrench.hpp"

#ifdef _WIN32
#define VDT_EXPORT extern "C" __declspec(dllexport)
#else
#define VDT_EXPORT extern "C" __attribute__((visibility("default")))
#endif

namespace flight = aerodt::digital_twin::simulation::control::simple_flight;
using aerodt::foundation::math::Vector3;
using aerodt::digital_twin::simulation::actuation::VariablePitchRotor;

VDT_EXPORT double aerodt_vdt_rotor_limit_v1(const VariablePitchRotor* rotor, double speed, double pitch,
                                            double density, double voltage) {
  return rotor && rotor->Valid() ? rotor->Limit(speed, pitch, density, voltage) : -1.;
}

VDT_EXPORT double aerodt_vdt_rotor_speed_v1(const VariablePitchRotor* rotor, double thrust, double speed,
                                            double pitch, double density, double top) {
  return rotor && rotor->Valid() ? rotor->SpeedFor(thrust, speed, pitch, density, top) : -1.;
}

// Units: kg m², rad, rad/s and N m. The two front hinges are scheduled by the pilot.
VDT_EXPORT void aerodt_vdt_attitude(const double* tensor, const double* error, const double* rate_goal,
                                   const double* rates, const double* tuning, double* out) {
  aerodt::foundation::math::Matrix3 inertia;
  std::copy_n(tensor, 9, inertia.values.begin());
  const auto vec = [](const double* v) { return Vector3{v[0], v[1], v[2]}; };
  const auto m = flight::TrackAttitude(inertia, vec(error), vec(rate_goal), vec(rates),
                                      tuning[0], tuning[1], tuning[2]);
  out[0] = m.x; out[1] = m.y; out[2] = m.z;
}

// Four propeller thrusts, aileron, left and right ruddervator, in that order.
VDT_EXPORT int aerodt_vdt_allocate(const double* columns, const double* target, double* out) {
  using namespace flight::bounded_wrench;
  std::array<Six, 7> effect;
  Six request;
  for (size_t i = 0; i < effect.size(); ++i) std::copy_n(columns + i * 6, 6, effect[i].begin());
  std::copy_n(target, 6, request.begin());
  constexpr std::array<double, 7> low{0,0,0,0,-1,-1,-1}, high{1,1,1,1,1,1,1};
  std::array<std::byte, 16384> storage;
  std::pmr::monotonic_buffer_resource scratch(storage.data(), storage.size());
  return Allocate(effect, request, low, high, std::span<double>(out, 7), scratch);
}
