#include "../../model_library/packages/vehicles/air/front_tiltrotor_uam/0.1.0/front_tiltrotor_config.hpp"
#include "../../model_library/packages/vehicles/air/front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"
#include "../../model_library/packages/vehicles/air/joby_tiltrotor_uam/0.1.0/joby_tiltrotor_config.hpp"
#include "../../model_library/packages/vehicles/air/amvlab_tiltrotor_uam/0.1.0/amvlab_tiltrotor_config.hpp"
#include "../../model_library/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0/conventional1600_config.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/simple_flight_mixer.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/bounded_wrench.hpp"
#include "aerodt/digital_twin/runtime/uam_vehicle_runtime.hpp"

#include <algorithm>
#include <future>
#include <iostream>
#include <stdexcept>

using namespace aerodt::digital_twin::runtime;
using namespace aerodt::digital_twin::simulation::control::simple_flight;
using aerodt::foundation::math::Quaternion;
void Require(bool value, const char* message) { if (!value) throw std::runtime_error(message); }

void CheckFlightAllocationStorage() {
  // Normal four-, six- and eight-rotor airframes have up to four extra
  // surface channels. They must work without asking the fallback allocator.
  for (std::size_t n : {7, 9, 12, 17}) {
    std::vector<bounded_wrench::Six> columns(n);
    std::vector<double> lower(n, 0.), upper(n, 1.), command(n);
    for (std::size_t i = 0; i < n; ++i) columns[i][i % 6] = 1.;
    std::pmr::monotonic_buffer_resource fallback;
    auto* arena = n <= 12 ? std::pmr::null_memory_resource() : &fallback;
    const bounded_wrench::Six target{100., -1., .5, .7, .1, .6};
    Require(bounded_wrench::Allocate(columns, target, lower, upper, command, *arena),
            "bounded allocation did not converge");
    bounded_wrench::Six sum{};
    for (std::size_t i = 0; i < n; ++i) {
      Require(command[i] >= 0. && command[i] <= 1., "out of bounds");
      sum[i % 6] += command[i];
    }
    Require(sum[0] == (n + 5) / 6 && sum[1] == 0., "wrong active bounds");
    for (std::size_t j = 2; j < 6; ++j)
      Require(std::abs(sum[j] - target[j]) < 1.e-9, "free channel drift");
  }
}

void CheckTrimSweep(const WrenchMixer& mixer) {
  const auto& model = mixer.Model();
  WrenchAllocation sample;
  for (const double tilt : {0., .38, 1.43}) {
    MixerFeedback feedback;
    feedback.rotor_rotations.resize(model.rotors.size());
    for (const auto& t : model.tilts)
      feedback.rotor_rotations[t.rotor_index] = Quaternion::FromAxisAngle(t.parameters.axis, tilt);
    feedback.velocity_ned_mps = {12. + 24.*tilt, 3., -2.};
    const aerodt::digital_twin::contracts::Wrench request{
        .force_ned_n={300., -200., -model.force_scale_n}, .torque_body_nm={15., -90., 5.}};
    WrenchMixer varied(model);
    WrenchMixer::TrimSweep sweep(varied, request, feedback);
    // A later environment update is for the next measurement. Air density
    // and wind must be consistent throughout this search.
    auto weather = model.environment;
    weather.air_density_kgpm3 *= .86;
    weather.wind_velocity_ned_mps = {4., 6., -1.};
    varied.SetEnvironment(weather);
    for (const double pitch : {-.25, -.04, .18, .04, -.04}) {
      feedback.body_to_ned = Quaternion::FromRollPitchYaw(.08, pitch, .34);
      const auto expected = mixer.Allocate(request, feedback, 0.);
      sweep.At(feedback.body_to_ned, sample);
      Require(sample.commands == expected.commands && sample.solver_converged == expected.solver_converged &&
              sample.lower_saturated == expected.lower_saturated && sample.upper_saturated == expected.upper_saturated &&
              (sample.residual.force_ned_n - expected.residual.force_ned_n).Norm() == 0. &&
              (sample.residual.torque_body_nm - expected.residual.torque_body_nm).Norm() == 0.,
              "attitude sweep must exactly reproduce independent wrench solves");
    }
    WrenchMixer::TrimSweep next(varied, request, feedback);
    next.At(feedback.body_to_ned, sample);
    const auto changed = varied.Allocate(request, feedback, 0.);
    Require(sample.commands == changed.commands &&
            (sample.residual.force_ned_n - changed.residual.force_ned_n).Norm() == 0.,
            "new sweep picks up new wind and density");
  }
}

void CheckJobyTiltGeometry() {
  using namespace aerodt::digital_twin::simulation::actuation;
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  ApplyJobyTiltrotorConfig(config);
  Require(ParseAirframe(config.airframe_id) == Airframe::vtol_joby_tiltrotor, "Joby airframe identity");
  Require(config.rotors.size() == 6 && config.tilts.size() == 6, "six Joby rotor and hinge pairs");
  const WrenchMixer mixer(BuildWrenchMixerModel(config));
  CheckTrimSweep(mixer);
  MixerFeedback feedback;
  feedback.rotor_rotations.resize(6);
  const auto hover = mixer.Allocate({.force_ned_n={0,0,-2400*9.80665}},feedback,0);
  Require(hover.solver_converged && hover.residual.force_ned_n.Norm() < 0.02 &&
      hover.residual.torque_body_nm.Norm() < 0.02, "six-rotor hover wrench balance");
  for (std::size_t index = 0; index < config.tilts.size(); ++index) {
    const auto& hinge = config.tilts[index];
    TiltActuator actuator(hinge.parameters);
    const auto tilt = actuator.Update(1,std::chrono::seconds(20));
    const double expected = (index < 4 ? 1.0 : -1.0) * std::numbers::pi/2;
    Require(std::abs(tilt.angle_rad - expected) < 1e-10, "signed observation at wingborne tilt");
    const RotorActuator rotor(config.rotors[index].parameters);
    const auto thrust = rotor.PredictSteadyOutput(.5,tilt.rotation,1);
    Require(thrust.force_body_n.x > 1000 && std::abs(thrust.force_body_n.z) < 1e-8,
        "each Joby propeller produces forward thrust at full tilt");
    const auto upright = actuator.Update(0,std::chrono::seconds(20));
    Require(std::abs(upright.angle_rad) < 1e-10, "each Joby hinge returns upright");
  }
}

void CheckAmvlabTiltGeometry() {
  using namespace aerodt::digital_twin::simulation::actuation;
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  ApplyAmvlabTiltrotorConfig(config);
  Require(ParseAirframe(config.airframe_id) == Airframe::vtol_octo_tiltrotor, "AMVLab airframe identity");
  Require(TiltsEveryRotor(Airframe::vtol_octo_tiltrotor) && UsesWrenchAllocation(Airframe::vtol_octo_tiltrotor),
      "eight-tilt airframe allocates every tilted rotor");
  Require(config.rotors.size() == 8 && config.tilts.size() == 8, "eight AMVLab rotor and hinge pairs");
  const WrenchMixer mixer(BuildWrenchMixerModel(config));
  CheckTrimSweep(mixer);
  MixerFeedback feedback;
  feedback.rotor_rotations.resize(8);
  const auto hover = mixer.Allocate({.force_ned_n={0,0,-3200*9.80665}},feedback,0);
  Require(hover.solver_converged && hover.residual.force_ned_n.Norm() < 0.02 &&
      hover.residual.torque_body_nm.Norm() < 0.02, "eight-rotor hover wrench balance");
  double lowest = 1, highest = 0;
  for (const auto& rotor : config.rotors) {
    const auto command = hover.commands[std::find(config.actuator_order.begin(), config.actuator_order.end(),
        rotor.id) - config.actuator_order.begin()];
    lowest = std::min(lowest, command); highest = std::max(highest, command);
  }
  Require(highest < 0.8 && highest - lowest < 0.2, "hover shares the weight with reserve on every rotor");
  for (std::size_t index = 0; index < config.tilts.size(); ++index) {
    TiltActuator actuator(config.tilts[index].parameters);
    const auto tilt = actuator.Update(1,std::chrono::seconds(20));
    Require(std::abs(tilt.angle_rad - std::numbers::pi/2) < 1e-10, "every hinge swings forward the same way");
    const RotorActuator rotor(config.rotors[index].parameters);
    const auto thrust = rotor.PredictSteadyOutput(.5,tilt.rotation,1);
    Require(thrust.force_body_n.x > 1000 && std::abs(thrust.force_body_n.z) < 1e-8,
        "each AMVLab propeller produces forward thrust at full tilt");
  }
}

void CheckConcurrentAllocation(const WrenchMixerModel& model) {
  const WrenchMixer mixer(model);
  std::vector<MixerFeedback> feedback(8);
  std::vector<aerodt::digital_twin::contracts::Wrench> requests(8);
  std::vector<WrenchAllocation> expected;
  for (std::size_t k=0;k<feedback.size();++k) {
    auto& f=feedback[k];
    f.rotor_rotations.resize(4);
    f.body_to_ned=Quaternion::FromRollPitchYaw(.01*k,-.02*k,.1*k);
    f.velocity_ned_mps={4.*k,1.*k,-.1*k};
    for (const auto& t:model.tilts)
      f.rotor_rotations[t.rotor_index]=Quaternion::FromAxisAngle(t.parameters.axis,.15*k);
    requests[k]={.force_ned_n={100.*k,-50.*k,-1600*9.80665},.torque_body_nm={20.*k,80.*k,-10.*k}};
    expected.push_back(mixer.Allocate(requests[k],f,.1*k,k==7));
    const auto predicted=mixer.Predict(expected.back().commands,f);
    Require((predicted.force_ned_n-expected.back().predicted.force_ned_n).Norm()==0 &&
            (predicted.torque_body_nm-expected.back().predicted.torque_body_nm).Norm()==0,
            "allocation scratch preserves independent actuator prediction");
    for (const auto& r:model.rotors)
      Require(expected.back().commands[r.command_index]>=0 &&
              expected.back().commands[r.command_index]<=model.limits.maximum_rotor_output,
              "allocation scratch preserves rotor bounds");
  }
  std::vector<std::future<void>> workers;
  for (std::size_t worker=0;worker<4;++worker) workers.push_back(std::async(std::launch::async,[&,worker] {
    for (std::size_t repeat=0;repeat<16;++repeat) {
      const auto k=(repeat+worker)%feedback.size();
      const auto actual=mixer.Allocate(requests[k],feedback[k],.1*k,k==7);
      const auto& e=expected[k];
      Require(actual.commands==e.commands && actual.lower_saturated==e.lower_saturated &&
              actual.upper_saturated==e.upper_saturated && actual.solver_converged==e.solver_converged &&
              (actual.predicted.force_ned_n-e.predicted.force_ned_n).Norm()==0 &&
              (actual.predicted.torque_body_nm-e.predicted.torque_body_nm).Norm()==0 &&
              (actual.residual.force_ned_n-e.residual.force_ned_n).Norm()==0 &&
              (actual.residual.torque_body_nm-e.residual.torque_body_nm).Norm()==0,
              "const mixer calls must own independent scratch and preserve every output");
    }
  }));
  for (auto& worker:workers) worker.get();
}

void CheckVelocitySamples(UamRuntimeConfig config, UamTickResult& output) {
  // A flight batch can hand its consumed storage back on every tick. Even a
  // different preceding airframe must not leak actuator names or diagnostics.
  config.initial_position_ned_m = {0., 0., -120.};
  UamVehicleRuntime reference(config), batched(config);
  const VelocityYawAngleGoalNed goal{.velocity_ned_mps={12., .2, -.1}, .yaw_angle_ned_rad=.04};
  UamTickResult retained;
  for (int i = 0; i < 128; ++i) {
    const auto expected = reference.AdvanceVelocityGoal(goal, i < 96);
    const auto* rotors = output.rotors.data();
    const auto* tilts = output.tilts.data();
    const auto* surfaces = output.control_surfaces.data();
    output.upward_wing_force_n = -1.;
    batched.AdvanceVelocityGoalInto(output, goal, i < 96);
    Require(i == 0 || (output.rotors.data() == rotors && output.tilts.data() == tilts &&
                       output.control_surfaces.data() == surfaces), "reuse consumed actuator storage");
    Require(output.state.vehicle.time.elapsed == expected.state.vehicle.time.elapsed &&
            (output.state.vehicle.position_ned_m - expected.state.vehicle.position_ned_m).Norm() == 0. &&
            output.actuator_commands == expected.actuator_commands &&
            output.upward_wing_force_n == expected.upward_wing_force_n &&
            output.front_tilt_diagnostics.has_value() == expected.front_tilt_diagnostics.has_value() &&
            output.model_based_diagnostics.has_value() == expected.model_based_diagnostics.has_value() &&
            output.allocation.has_value() == expected.allocation.has_value() &&
            output.rotors.size() == config.rotors.size() && output.tilts.size() == config.tilts.size() &&
            output.control_surfaces.size() == config.lifting_surfaces.size(),
            "batch output is the complete single-tick sample");
    for (std::size_t k = 0; k < output.rotors.size(); ++k)
      Require(output.rotors[k].id == config.rotors[k].id &&
              output.rotors[k].value.angle_rad == expected.rotors[k].value.angle_rad, "rotor and phase");
    for (std::size_t k = 0; k < output.tilts.size(); ++k)
      Require(output.tilts[k].id == config.tilts[k].id &&
              output.tilts[k].value.rate_radps == expected.tilts[k].value.rate_radps, "hinge and rate");
    for (std::size_t k = 0; k < output.control_surfaces.size(); ++k)
      Require(output.control_surfaces[k].id == config.lifting_surfaces[k].control_actuator_id &&
              output.control_surfaces[k].value.angle_rad == expected.control_surfaces[k].value.angle_rad,
              "surface and deflection");
    if (i == 0) retained = output;
  }
  Require(retained.state.vehicle.time.elapsed == config.step &&
          retained.rotors.front().value.angle_rad != output.rotors.front().value.angle_rad,
          "a retained sample owns its values");
}

int main() {
  try {
    CheckFlightAllocationStorage();
    CheckJobyTiltGeometry();
    CheckAmvlabTiltGeometry();
    auto config = LoadAeroDTAirTaxiRuntimeConfig();
    auto h2 = config; ApplyRepresentativeConfig(h2);
    for (const auto& tilt : h2.tilts)
      Require(std::isinf(tilt.parameters.maximum_acceleration_radps2), "keep the H2 reference response");
    UamTickResult reusable;
    for (auto apply : {ApplyConventional1600Config, ApplyFrontTiltrotorOperationalConfig,
                       ApplyJobyTiltrotorConfig, ApplyAmvlabTiltrotorConfig}) {
      auto aircraft = config;
      apply(aircraft);
      CheckVelocitySamples(aircraft, reusable);
      for (const auto& tilt : aircraft.tilts)
        Require(std::isfinite(tilt.parameters.maximum_rate_radps) &&
                std::isfinite(tilt.parameters.maximum_acceleration_radps2),
                "operational tilt hinges need rate and acceleration limits");
    }
    ApplyFrontTiltrotorConfig(config);
    Require(config.fast_physics.mass_kg == h2.fast_physics.mass_kg, "preserve calibrated mass");
    Require(config.tilts.size() == 2 && config.rotors.size() == 4, "four rotors, two tilts");
    Require(ParseAirframe(config.airframe_id) == config.airframe, "package airframe spelling");
    auto model = BuildWrenchMixerModel(config);
    CheckTrimSweep(WrenchMixer(model));
    CheckConcurrentAllocation(model);
    {
      auto expanded=model;
      // Two 36-by-36 solver matrices alone exceed the 16 KiB local buffer.
      // Valid future surface layouts must keep working through heap fallback.
      const auto surface=expanded.surfaces.front();
      while (expanded.surfaces.size()<32) {
        auto extra=surface;
        extra.id="additional_surface_"+std::to_string(expanded.surfaces.size());
        extra.command_index=expanded.limits.actuator_count++;
        expanded.surfaces.push_back(extra);
      }
      CheckConcurrentAllocation(expanded);
    }
    SimpleFlightMixer mixer(config.airframe, config.mixer, model);
    MixerFeedback feedback; feedback.rotor_rotations.resize(4);
    const aerodt::digital_twin::contracts::Wrench hover{.force_ned_n = {0,0,-1600*9.80665}};
    auto allocation = mixer.AllocateWrench(hover, feedback, 0);
    Require(allocation.solver_converged && allocation.residual.force_ned_n.Norm() < 0.01 &&
            allocation.residual.torque_body_nm.Norm() < 0.01, "hover allocation balances all six axes");
    for (const auto& r : model.rotors)
      Require(std::abs(allocation.commands[r.command_index] - 0.625) < 1e-6, "independent hover thrust");
    const auto original = allocation.commands;
    const auto cutoff = mixer.AllocateWrench(hover, feedback, 0, true);
    for (const auto& r : model.rotors)
      Require(cutoff.commands[r.command_index] == 0, "manual cutoff removes rotor authority in the single allocator");
    Require(cutoff.residual.force_ned_n.Norm() > 15000, "cutoff keeps unmet lift visible");
    {
      auto equal_weights=model;equal_weights.moment_priority=1;equal_weights.vertical_priority=1;
      SimpleFlightMixer unprioritized(config.airframe,config.mixer,equal_weights);
      auto transient=feedback;transient.velocity_ned_mps={12,0,0};
      for (const auto& t:model.tilts) transient.rotor_rotations[t.rotor_index]=
          Quaternion::FromAxisAngle(t.parameters.axis,10*std::numbers::pi/180);
      const aerodt::digital_twin::contracts::Wrench demand{
          .force_ned_n={1000,0,-1600*9.80665},.torque_body_nm={0,1000,0}};
      const auto before=unprioritized.AllocateWrench(demand,transient,0);
      const auto after=mixer.AllocateWrench(demand,transient,0);
      Require(after.solver_converged &&
          std::abs(after.residual.torque_body_nm.y)<std::abs(before.residual.torque_body_nm.y)*0.1,
          "when wrench is infeasible preserve pitch authority ahead of forward acceleration");
      Require(std::abs(after.residual.force_ned_n.z)<std::abs(before.residual.force_ned_n.z),
          "allocation priority also preserves vertical lift");
      Require(std::abs(after.residual.force_ned_n.x)>std::abs(before.residual.force_ned_n.x),
          "unachievable forward force remains visible as a residual");
    }
    for (const auto& t : model.tilts) feedback.rotor_rotations[t.rotor_index] =
        Quaternion::FromAxisAngle(t.parameters.axis, std::numbers::pi/3);
    auto predicted = mixer.Geometry().Predict(original, feedback);
    std::vector<aerodt::digital_twin::simulation::actuation::RotorOutput> actual;
    for (std::size_t i = 0; i < 4; ++i) {
      auto p = model.rotors[i].parameters; p.smoothing_time_constant_s = 0;
      aerodt::digital_twin::simulation::actuation::RotorActuator rotor(p);
      rotor.SetTilt(feedback.rotor_rotations[i]);
      auto output = rotor.Update(original[model.rotors[i].command_index], std::chrono::milliseconds(4));
      Require(p.position_body_m.x > 0 || std::abs(output.force_body_n.x) < 1e-10, "rear thrust stays vertical");
      actual.push_back(output);
    }
    auto wrench = aerodt::digital_twin::simulation::actuation::AggregateRotorWrench(actual.data(), actual.size(), {});
    Require((predicted.force_ned_n - wrench.force_ned_n).Norm() < 1e-9 &&
            (predicted.torque_body_nm - wrench.torque_body_nm).Norm() < 1e-9, "prediction equals actual actuator wrench");
    Require(std::abs(wrench.torque_body_nm.x) < 1e-9 && std::abs(wrench.torque_body_nm.z) < 1e-9,
            "symmetric tilts do not induce roll or yaw");
    Require(std::abs(wrench.torque_body_nm.y) > 1000, "front tilt pitch imbalance is real");
    auto impossible = mixer.AllocateWrench({.force_ned_n={0,0,-1e6}}, feedback, 1);
    Require(impossible.residual.force_ned_n.Norm() > 9e5 &&
            std::count(impossible.upper_saturated.begin(), impossible.upper_saturated.end(), true) > 0,
            "unachievable wrench reports residual and saturation");
    // Reordering declarations and commands must not swap front/rear roles.
    std::reverse(config.rotors.begin(), config.rotors.end());
    std::reverse(config.actuator_order.begin(), config.actuator_order.end());
    auto reordered = BuildWrenchMixerModel(config);
    SimpleFlightMixer other(config.airframe, config.mixer, reordered);
    feedback.rotor_rotations.assign(4, {});
    auto again = other.AllocateWrench(hover, feedback, 0);
    Require(again.residual.force_ned_n.Norm() < 0.01, "ID mapping survives declaration order");
    config.initial_position_ned_m={0,0,-150};
    UamVehicleRuntime runtime(config);
    double previous_angle=0;
    for (int k=0;k<100;++k) {
      auto tick=runtime.Advance({.tilt=1,.wrench_request=hover});
      std::vector<aerodt::digital_twin::simulation::actuation::RotorOutput> values;
      for (const auto& r:tick.rotors) {
        values.push_back(r.value);
        if (r.id=="Prop_RL_actuator" || r.id=="Prop_RR_actuator")
          Require(std::abs(r.value.force_body_n.x)<1e-10,"runtime rear axes stay fixed under front command");
      }
      const auto sum=aerodt::digital_twin::simulation::actuation::AggregateRotorWrench(values.data(),values.size(),tick.state.vehicle.orientation_body_to_ned);
      Require((sum.force_ned_n-runtime.PendingWrench().force_ned_n).Norm()<1e-9 &&
              (sum.torque_body_nm-runtime.PendingWrench().torque_body_nm).Norm()<1e-9,
              "actual per-rotor forces are exactly the pending physics wrench");
      const auto& tilt=tick.tilts.front().value;
      Require(tilt.mapped_control==1 && tilt.angle_rad<0.05,"command is distinct from measured tilt");
      Require(tilt.angle_rad-previous_angle<=config.front_tilt_control.tilt_rate_radps*.004+1e-12,"mechanical tilt slew bound");
      previous_angle=tilt.angle_rad;
      Require(tick.state.vehicle.time.elapsed==config.step*(k+1),"single discrete clock advance");
    }
    reordered.tilts[0].rotor_index = 0; // reversed declarations: index 0 is a rear rotor
    bool rejected = false;
    try { WrenchMixer invalid(reordered); } catch (const std::invalid_argument&) { rejected = true; }
    Require(rejected, "rear tilt references must be rejected");
    {
      auto operational=LoadAeroDTAirTaxiRuntimeConfig();
      ApplyFrontTiltrotorOperationalConfig(operational);
      // ID selection must survive a different surface declaration order.
      std::reverse(operational.lifting_surfaces.begin(),operational.lifting_surfaces.end());
      const auto geometry=BuildWrenchMixerModel(operational);
      SimpleFlightMixer operational_mixer(operational.airframe,operational.mixer,geometry);
      FrontTiltrotorController controller(operational.fast_physics.mass_kg,
          operational.fast_physics.inertia_body_kg_m2,operational.fast_physics.gravity_ned_mps2,
          operational.simple_flight,operational.front_tilt_control);
      MixerFeedback measured;
      measured.rotor_rotations.resize(geometry.rotors.size());
      measured.surface_angles_rad.resize(geometry.surfaces.size());
      measured.velocity_ned_mps={40,0,0};
      for (const auto& t:geometry.tilts)
        measured.rotor_rotations[t.rotor_index]=Quaternion::FromAxisAngle(t.parameters.axis,1.4);
      aerodt::digital_twin::contracts::VehicleState state;
      state.linear_velocity_ned_mps=measured.velocity_ned_mps;
      const VelocityYawAngleGoalNed goal{.velocity_ned_mps=measured.velocity_ned_mps};
      for (std::size_t i=0;i<geometry.surfaces.size();++i)
        if (geometry.surfaces[i].id!="Elevator_actuator")
          measured.surface_angles_rad[i]=geometry.surfaces[i].actuator.rotation_rate_rad_per_unit;
      Require(!controller.Update(goal,true,state,measured,std::chrono::milliseconds(4),operational_mixer).actuator_reserve_limited,
          "symmetric wing unloading must not latch pitch recovery");
      for (std::size_t i=0;i<geometry.surfaces.size();++i)
        if (geometry.surfaces[i].id=="Elevator_actuator")
          measured.surface_angles_rad[i]=geometry.surfaces[i].actuator.rotation_rate_rad_per_unit*.95;
      Require(controller.Update(goal,true,state,measured,std::chrono::milliseconds(4),operational_mixer).actuator_reserve_limited,
          "actual pitch surface saturation requests rotor authority by ID");
      Require(!controller.Update(goal,false,state,measured,std::chrono::milliseconds(4),operational_mixer).actuator_reserve_limited,
          "rotor recovery clears the wing reserve latch");
      operational.front_tilt_control.transition_reserve_surface_ids={"unknown_surface"};
      bool invalid_id=false;
      try { (void)BuildWrenchMixerModel(operational); } catch (const std::invalid_argument&) { invalid_id=true; }
      Require(invalid_id,"unknown reserve surface must not silently disable protection");
    }
    std::cout << "AERODT_FRONT_TILT_GEOMETRY=PASS\n";
  } catch (const std::exception& e) { std::cerr << e.what() << '\n'; return 1; }
}
