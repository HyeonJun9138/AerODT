# Conventional 1,600 kg automatic and manual model selection

The user requested increasing the ordinary aircraft and its existing manual
controller to 1,600 kg. This supersedes the earlier request to keep the deployment
default at 10 kg. Preserve both the original 10 kg binaries/package and the frozen
PC73 H2 reference. Add `conventional1600/0.1.0`, deriving its physical definition
from that H2 source without enlarging thrust or wing area. Front-only tilt remains
a separate explicit selection.

Both automatic and manual binaries use this one package. Automatic guidance uses
the existing H2 controller. Manual attitude assistance uses the same H2 model,
inertia and measured-tilt moment effectiveness, sharing its existing mixer path.
Manual intent enters runtime as a typed attitude/throttle goal; runtime integrates
the previous wrench, updates sensors, calculates controls and updates actuators
in the existing order. No free-flight state correction is introduced.

The old manual vertical controller hard-capped collective at 0.35, below the
approximately 0.625 needed to hover at 1,600 kg. Make limits model parameters with
legacy defaults unchanged. Package-specific manual settings also define slew and
cruise speed. The fine 7–13% lever band and
10% neutral hold remain; zero retains cutoff semantics. For this heavy model,
wing-mode assistance reuses H2 force balance and measured-speed transition gates.
The lever sets a bounded speed demand up to 55 m/s, pitch requests climb/descent,
and roll/yaw request turns. Returning to rotor mode decelerates while retaining
altitude before restoring direct attitude assistance. These are command-policy
changes, not physical-state corrections; the original 10 kg manual mapping stays
available through its existing DLL.

In rotor mode, centred sticks brake residual horizontal drift with bounded real
bank/pitch commands. This replaces the rapid passive slowdown of the former
lightweight model with explicit, package-tuned velocity damping. It does not lock
position and never overwrites velocity. Complete reverse assistance below 0.05 m/s
before handing back to rotor attitude control, to avoid carrying residual drift
into a manual landing.

Final operational tuning limits horizontal acceleration demands to 1.5 m/s² and
uses a 0.9 rad/s wing attitude frequency. The unrestricted H2 demand produced more
than 6 m altitude loss during abrupt reverse transition; the reference H2 source
remains frozen. Manual neutral braking uses 0.4/s velocity feedback, bounded to
0.14 rad, and a 0.3/s collective slew limit. Physical thrust, wing area, inertia
and mass are inherited without enlargement. The automatic transition probe now
explicitly disables low-speed rotor tilt assistance when testing vertical return;
otherwise a nonzero final angle was itself part of the requested command.

New C++ configuration members and an additive attitude-goal method require a full
native rebuild. Existing H2 automatic raw replay parity must still pass. Additive
read-only model/actuator C ABI observations identify the actually loaded model;
existing step arrays retain their length and order. Updated library selection
prefers the new versioned binaries only after validation and deployment; explicit
library selection remains available for reference/legacy runs.

Final commands, evidence, failures and operational limits belong to the validation
report and development log; adding this ADR alone does not mark flight acceptance.

Manual lateral-contact tests exposed a preserved ProjectAirSim compatibility
formula: tangential impulse was added as velocity without division by mass, and
angular impulse lacked inverse inertia. At 1,600 kg, a ~0.7 m/s sideslip created
an unphysical speed above 150 m/s at contact. Add package opt-in
`ContactParameters::physical_impulse_units`: transform the impact arm into body
coordinates, use impulse/mass and inverse-inertia angular impulse, and bound
tangential impulse by Coulomb friction. Enable it only for the new operational
package; reference H2, front-tilt and 10 kg parity remain unchanged. Regression
checks require mass-scaled response invariance and dissipating kinetic energy.

The additive actuator observation fields `controller_id`, `mass_kg` and
`manual_speed_limit_mps` identify the loaded package. Old payloads remain valid.
The manual bridge exports `aerodt_manual_actuator_observation_v1`; the original
13-element state and automatic 17-element state arrays are unchanged. The Python
manual AP caps requested airspeed using the observed model limit; native guidance
also enforces it. No new allocator or renderer access to physics is introduced.

Deployment prefers the versioned conventional binaries, with explicit path and
process-local environment overrides retaining priority. The Desktop Physical
adapter was updated to accept the current additive ABI and the new binary was
placed beside its old binary. The existing user server was not restarted.
Legacy manual regression modules now explicitly select the preserved 10 kg
library; new native tests verify the actual deployed 1,600 kg defaults separately.

The conventional package retains the existing four-shroud AirTaxi visual; KP2A
is the front-only visual. The measured visual adapter now also maps conventional
rotor IDs to each corresponding shroud/propeller, using individual actual angle
and RPM. The replay selects its asset from the observed topology. No mesh or
physics definition is changed to fit the renderer.
