#include <cmath>
#include <iomanip>
#include <iostream>
#include <numbers>
#include <sstream>
#include <stdexcept>

#include "aerodt/data/run_recorder.hpp"
#include "aerodt/digital_twin/runtime/uam_runtime_config.hpp"
#include "aerodt/digital_twin/runtime/uam_vehicle_runtime.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/simple_flight_mixer.hpp"
#include "digital_twin/model_library/packages/vehicles/air/front_tiltrotor_uam/0.1.0/front_tiltrotor_config.hpp"
#include "digital_twin/model_library/packages/vehicles/air/front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"
#include "digital_twin/model_library/packages/vehicles/air/joby_tiltrotor_uam/0.1.0/joby_tiltrotor_config.hpp"
#include "digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0/conventional1600_config.hpp"

using namespace aerodt::digital_twin::runtime;
using namespace aerodt::digital_twin::simulation::control::simple_flight;
using aerodt::foundation::math::Quaternion;

namespace {
void Vector(std::ostream& o, const aerodt::foundation::math::Vector3& v) {
  o << '[' << v.x << ',' << v.y << ',' << v.z << ']';
}
int Response(const std::string& model_name, const std::string& scenario) {
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  if (model_name == "front_tiltrotor") ApplyFrontTiltrotorConfig(config);
  else if (model_name == "front_tiltrotor_operational") ApplyFrontTiltrotorOperationalConfig(config);
  else if (model_name == "representative1600_h2") ApplyRepresentativeConfig(config);
  else if (model_name == "conventional1600") ApplyConventional1600Config(config);
  else if (model_name == "joby_tiltrotor") ApplyJobyTiltrotorConfig(config);
  else throw std::invalid_argument("Unknown explicit model selection.");
  const bool transition = scenario == "transition" || scenario == "partial_transition" || scenario == "abrupt_reverse" || scenario == "turn" || scenario == "cruise_turn";
  if (!transition && scenario != "altitude" && scenario != "velocity_x" && scenario != "velocity_y" &&
      scenario != "yaw" && scenario != "north_negative" && scenario != "east_negative" && scenario != "yaw_negative")
    throw std::invalid_argument("Unknown response case.");
  if (scenario == "partial_transition") config.front_tilt_control.maximum_tilt_rad = std::numbers::pi/4;
  double cruise_speed = 40.0;
  if (model_name == "conventional1600") cruise_speed = 55.0;
  else if (model_name == "joby_tiltrotor") cruise_speed = 48.0;
  config.initial_position_ned_m = {0,0,-150};
  config.initial_orientation_body_to_ned = {};
  UamVehicleRuntime runtime(config);
  aerodt::data::RunRecorder run("data/workspace", "uam_vehicle_probe",
      {{"mode", "response"}, {"scenario", scenario}, {"package", config.package_id},
       {"controller", config.controller_id}, {"pass_scope", "finite_execution_only; use evaluate_vehicle_probe.py"},
       {"step_s", "0.004"}, {"initial_height_m", "150"}, {"command_time_s", "40"},
       {"minimum_rotor_output", std::to_string(config.mixer.minimum_rotor_output)},
       {"cruise_speed_mps", std::to_string(scenario == "partial_transition" ? 30. : cruise_speed)}});
  const double dt = std::chrono::duration<double>(config.step).count();
  const double duration = scenario == "cruise_turn" ? 320. : transition ? 220.0 : 90.0;
  try {
    for (int k = 0; k < std::lround(duration/dt); ++k) {
      const double t = k*dt;
      double height = 150, north = 0, east = 0, yaw = 0;
      bool request = false;
      UamTickResult tick;
      if (t < 40 || scenario == "altitude") {
        if (scenario == "altitude" && t >= 40) height = 160;
        tick = runtime.AdvancePositionGoal({.position_ned_m={0,0,-height}});
      } else {
        if (scenario == "velocity_x") north = 5;
        if (scenario == "velocity_y") east = 2;
        if (scenario == "yaw") yaw = 10;
        if (scenario == "north_negative") north = -5;
        if (scenario == "east_negative") east = -2;
        if (scenario == "yaw_negative") yaw = -10;
        if (transition) {
          const double cruise = scenario == "partial_transition" ? 30 : cruise_speed;
          north = t < 140 ? std::min(cruise,(t-40)*1.0) : std::max(5.,cruise-(t-140)*1.0);
          request = t < 140;
          if (scenario == "abrupt_reverse") {
            north = t < 110 ? std::min(cruise_speed,(t-40)*(model_name=="conventional1600"?.9:.7)) : std::max(8.,cruise_speed-(t-110)*3.2);
            request = t < 110;
          }
          if (scenario == "turn") {
            const double heading=std::clamp((t-110)*0.02,0.,std::numbers::pi/2);
            const double speed=std::min(35.,(t-40)*0.7);
            north=speed*std::cos(heading);east=speed*std::sin(heading);
            yaw=heading*180/std::numbers::pi;request=true;
          }
          if (scenario == "cruise_turn") {
            const double heading=std::clamp((t-125)*.02,0.,std::numbers::pi/2);
            const double speed=t<110 ? std::min(45.,(t-40)*.7)
                : t<240 ? std::max(35.,45.-(t-110)*.5) : std::max(8.,35.-(t-240)*.8);
            north=speed*std::cos(heading);east=speed*std::sin(heading);
            yaw=heading*180/std::numbers::pi;request=t<240;
          }
        }
        const double down = std::clamp(0.25*(-height-runtime.State().position_ned_m.z),-2.5,2.5);
        tick = runtime.AdvanceVelocityGoal(VelocityYawAngleGoalNed{
          .velocity_ned_mps={north,east,down}, .yaw_angle_ned_rad=yaw*std::numbers::pi/180,
          .allow_rotor_tilt_assist=transition&&model_name!="conventional1600"}, request);
      }
      const auto& state = tick.state.vehicle;
      const auto rpy = GroundTruthStateEstimator(state).RollPitchYawRad();
      if (!state.position_ned_m.IsFinite() || !state.linear_velocity_ned_mps.IsFinite() ||
          std::abs(state.position_ned_m.z) > 1000 || state.linear_velocity_ned_mps.Norm() > 120)
        throw std::runtime_error("Response left finite research envelope.");
      std::ostringstream row;
      row << std::setprecision(17) << "{\"t_s\":" << (k+1)*dt << ",\"goal_height_m\":" << height
          << ",\"goal_vn_mps\":" << north << ",\"goal_ve_mps\":" << east << ",\"goal_yaw_deg\":" << yaw
          << ",\"transition_requested\":" << (request?"true":"false")
          << ",\"mode\":" << static_cast<int>(tick.transition.mode) << ",\"position_ned_m\":";
      Vector(row,state.position_ned_m); row << ",\"velocity_ned_mps\":"; Vector(row,state.linear_velocity_ned_mps);
      row << ",\"rpy_rad\":"; Vector(row,rpy);
      row << ",\"angular_velocity_body_radps\":"; Vector(row,state.angular_velocity_body_radps);
      row << ",\"rotor_wrench_force_ned_n\":"; Vector(row,tick.next_step_wrench.force_ned_n);
      row << ",\"rotor_wrench_moment_body_nm\":"; Vector(row,tick.next_step_wrench.torque_body_nm);
      row << ",\"rotors\":{";
      for (std::size_t i=0;i<tick.rotors.size();++i) {
        if (i) row << ','; const auto& r=tick.rotors[i];
        row << '"' << r.id << "\":{\"thrust_n\":" << r.value.thrust_n
            << ",\"speed_radps\":" << r.value.rotating_speed_radps
            << ",\"control_actual\":" << r.value.filtered_control << ",\"force_body_n\":";
        Vector(row,r.value.force_body_n); row << '}';
      }
      row << "},\"tilts\":{";
      for (std::size_t i=0;i<tick.tilts.size();++i) {
        if (i) row << ','; const auto& tilt=tick.tilts[i];
        row << '"' << tilt.id << "\":{\"command\":" << tilt.value.mapped_control
            << ",\"actual_rad\":" << tilt.value.angle_rad << '}';
      }
      row << "},\"surfaces\":{";
      for (std::size_t i=0;i<tick.control_surfaces.size();++i) {
        if (i) row << ',';
        row << '"' << tick.control_surfaces[i].id << "\":{\"actual_rad\":" << tick.control_surfaces[i].value.angle_rad << '}';
      }
      row << "},\"commands\":{";
      for (std::size_t i=0;i<tick.actuator_commands.size();++i) {
        if (i) row << ','; row << '"' << config.actuator_order[i] << "\":" << tick.actuator_commands[i];
      }
      row << '}';
      if (tick.allocation) {
        const auto& a=*tick.allocation;
        row << ",\"force_residual_n\":"; Vector(row,a.residual.force_ned_n);
        row << ",\"moment_residual_nm\":"; Vector(row,a.residual.torque_body_nm);
        row << ",\"requested_force_n\":"; Vector(row,a.requested.force_ned_n);
        row << ",\"requested_moment_nm\":"; Vector(row,a.requested.torque_body_nm);
        row << ",\"allocation_converged\":" << (a.solver_converged?"true":"false");
      }
      if (tick.front_tilt_diagnostics) {
        const auto& d=*tick.front_tilt_diagnostics;
        row << ",\"trim_rpy_rad\":"; Vector(row,d.trim_angles_rad);
        row << ",\"wing_lift_n\":" << d.wing_lift_n << ",\"rotor_headroom\":" << d.minimum_rotor_headroom
            << ",\"tilt_held\":" << (d.tilt_held?"true":"false")
            << ",\"horizontal_acceleration_fraction\":" << d.horizontal_acceleration_fraction
            << ",\"actuator_reserve_limited\":" << (d.actuator_reserve_limited?"true":"false");
      }
      if (tick.model_based_diagnostics) {
        const auto& d=*tick.model_based_diagnostics;
        row << ",\"trim_rpy_rad\":"; Vector(row,d.trim_angles_rad);
        row << ",\"model_trim_force_error_n\":"; Vector(row,d.trim_force_error_n);
      }
      row << '}';
      run.Write({.component="vehicle_response",.event="tick",.message=row.str()});
    }
    run.Finish(aerodt::data::RunStatus::passed);
  } catch (const std::exception& e) {
    run.Finish(aerodt::data::RunStatus::failed,e.what());
    std::cerr << "FAILED_RUN=" << run.RunDirectory().string() << '\n'; throw;
  }
  std::cout << "RESPONSE_RECORDED=" << run.RunDirectory().string() << '\n';
  return 0;
}
}

int main(int argc, char** argv) {
  try {
    if (argc==3 && std::string(argv[1])=="--describe" &&
        (std::string(argv[2])=="front_tiltrotor" || std::string(argv[2])=="joby_tiltrotor")) {
      auto c=LoadAeroDTAirTaxiRuntimeConfig();
      if (std::string(argv[2])=="joby_tiltrotor") ApplyJobyTiltrotorConfig(c);
      else ApplyFrontTiltrotorConfig(c);
      const auto model=BuildWrenchMixerModel(c);WrenchMixer validated(model);
      std::cout << "{\"package_id\":\"" << c.package_id << "\",\"version\":\"" << c.package_version
                << "\",\"airframe\":\"" << c.airframe_id << "\",\"controller\":\"" << c.controller_id
                << "\",\"physics\":\"" << c.physics_id << "\",\"mass_kg\":" << c.fast_physics.mass_kg
                << ",\"rotor_count\":" << c.rotors.size() << ",\"tilt_count\":" << c.tilts.size()
                << ",\"rotor_supported_turn_speed_mps\":" << c.rotor_supported_turn_speed_mps
                << ",\"front_rotor_ids\":[";
      bool separator=false;
      for (const auto& r:c.rotors) if (r.parameters.position_body_m.x>0) {
        if (separator) std::cout << ','; separator=true; std::cout << '"' << r.id << '"';
      }
      std::cout << "],\"rear_rotor_ids\":[";separator=false;
      for (const auto& r:c.rotors) if (r.parameters.position_body_m.x<0) {
        if (separator) std::cout << ','; separator=true; std::cout << '"' << r.id << '"';
      }
      std::cout << "],\"tilt_target_ids\":[";separator=false;
      for (const auto& t:c.tilts) {
        if (separator) std::cout << ','; separator=true; std::cout << '"' << t.target_rotor_id << '"';
      }
      std::cout << "]}\n";
      return 0;
    }
    if (argc == 4 && std::string(argv[1]) == "--response") return Response(argv[2], argv[3]);
    if (argc != 3 || std::string(argv[1]) != "--scan" || std::string(argv[2]) != "front_tiltrotor")
      throw std::invalid_argument("Usage: aerodt_uam_vehicle_probe --scan front_tiltrotor");
    auto config = LoadAeroDTAirTaxiRuntimeConfig();
    ApplyFrontTiltrotorConfig(config);
    const auto model = BuildWrenchMixerModel(config);
    SimpleFlightMixer mixer(config.airframe, config.mixer, model);
    aerodt::data::RunRecorder run("data/workspace", "uam_vehicle_probe",
        {{"mode", "equilibrium_scan"}, {"package", config.package_id},
         {"controller", config.controller_id}, {"pitch_search_deg", "[-20,20]; coarse 0.5, refine 0.01"},
         {"force_tolerance_n", "5"}, {"moment_tolerance_nm", "5"},
         {"roll_yaw_deg", "0"}, {"mass_kg", "1600"}, {"air_density_kgpm3", "1.225"}});
    const aerodt::digital_twin::contracts::Wrench request{
      .force_ned_n = config.fast_physics.gravity_ned_mps2 * -config.fast_physics.mass_kg};
    int feasible_count = 0;
    for (double speed : {0., 10., 20., 30., 40., 50., 55.}) {
      for (double tilt : {0., 15., 30., 45., 60., 75., 90.}) {
        MixerFeedback feedback;
        feedback.velocity_ned_mps = {speed, 0, 0};
        feedback.rotor_rotations.resize(model.rotors.size());
        for (const auto& t : model.tilts)
          feedback.rotor_rotations[t.rotor_index] = Quaternion::FromAxisAngle(t.parameters.axis, tilt * std::numbers::pi / 180);
        double best_cost = 1e100, best_pitch = 0;
        WrenchAllocation best;
        const auto consider = [&](double pitch) {
          feedback.body_to_ned = Quaternion::FromRollPitchYaw(0, pitch * std::numbers::pi / 180, 0);
          auto out = mixer.AllocateWrench(request, feedback, tilt / 90);
          const double cost = out.residual.force_ned_n.NormSquared() +
                              out.residual.torque_body_nm.NormSquared();
          if (cost < best_cost) { best_cost = cost; best_pitch = pitch; best = std::move(out); }
        };
        for (int p = -40; p <= 40; ++p) consider(p * 0.5);
        const double center = best_pitch;
        for (int p = -50; p <= 50; ++p)
          consider(std::clamp(center + p * 0.01, -20., 20.));
        const bool feasible = best.solver_converged && best.residual.force_ned_n.Norm() <= 5 &&
                              best.residual.torque_body_nm.Norm() <= 5;
        feasible_count += feasible;
        std::ostringstream row; row << std::setprecision(17)
          << "{\"speed_mps\":" << speed << ",\"tilt_deg\":" << tilt
          << ",\"pitch_deg\":" << best_pitch << ",\"force_residual_n\":" << best.residual.force_ned_n.Norm()
          << ",\"moment_residual_nm\":" << best.residual.torque_body_nm.Norm()
          << ",\"pitch_residual_nm\":" << best.residual.torque_body_nm.y
          << ",\"forward_residual_n\":" << best.residual.force_ned_n.x
          << ",\"vertical_residual_n\":" << best.residual.force_ned_n.z
          << ",\"feasible\":" << (feasible ? "true" : "false")
          << ",\"solver_converged\":" << (best.solver_converged ? "true" : "false")
          << ",\"actuators\":{";
        for (std::size_t i = 0; i < best.commands.size(); ++i) {
          if (i) row << ',';
          row << '"' << config.actuator_order[i] << "\":" << best.commands[i];
        }
        row << "}}";
        run.Write({.component = "equilibrium", .event = "sample", .message = row.str()});
        std::cout << speed << " m/s " << tilt << " deg pitch=" << best_pitch
                  << " residual=" << best.residual.force_ned_n.Norm() << " N, "
                  << best.residual.torque_body_nm.Norm() << " Nm " << (feasible ? "FEASIBLE" : "NO_TRIM") << '\n';
      }
    }
    run.Finish(aerodt::data::RunStatus::passed);
    std::cout << "SCAN_COMPLETED feasible=" << feasible_count << "/49 RUN=" << run.RunDirectory().string() << '\n';
  } catch (const std::exception& e) { std::cerr << e.what() << '\n'; return 1; }
}
