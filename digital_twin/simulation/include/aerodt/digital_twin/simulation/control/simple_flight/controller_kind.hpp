#pragma once

namespace aerodt::digital_twin::simulation::control::simple_flight {
// Explicit policy selection, independent of the rigid-body dynamics engine.
// The H2 compatibility flag resolves to model_based_tiltrotor_h2 at assembly.
enum class ControllerKind { simple_flight, model_based_tiltrotor_h2, front_tiltrotor, joby_tiltrotor, octo_tiltrotor };
}
