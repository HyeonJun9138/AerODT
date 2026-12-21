set(profile_file "${PROJECT_SOURCE_DIR}/digital_twin/model_library/packages/vehicles/air/civil_fixed_wing/1.0.0/profiles.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${profile_file}")
file(READ "${profile_file}" profiles)
string(JSON count LENGTH "${profiles}" models)
math(EXPR last "${count} - 1")
set(rows "")
foreach(i RANGE 0 ${last})
  string(JSON model MEMBER "${profiles}" models ${i})
  string(APPEND rows "  {.id = \"${model}\"")
  foreach(field mass_kg wingspan_m length_m body_clearance_m wing_area_m2 incidence_deg stall_alpha_deg
                lift_slope_per_rad zero_lift_drag span_efficiency servo_response_s roll_stability
                pitch_stability yaw_stability roll_damping pitch_damping yaw_damping aileron_moment
                elevator_moment rudder_moment prop_count prop_diameter_m max_rpm thrust_coefficient
                motor_response_s prop_pitch_speed_mps rotation_speed_mps approach_speed_mps
                cruise_speed_mps battery_wh max_power_w)
    string(JSON value GET "${profiles}" models ${model} ${field})
    if(field STREQUAL "prop_count")
      string(JSON powered_count ERROR_VARIABLE missing LENGTH "${profiles}" models ${model} runway_actuators powered_rotors)
      if(NOT missing)
        set(value ${powered_count})
      endif()
      set(field runway_powered_prop_count)
    endif()
    string(APPEND rows ", .${field} = ${value}")
  endforeach()
  foreach(field wheelbase_m nose_load_fraction)
    string(JSON value ERROR_VARIABLE missing GET "${profiles}" models ${model} ${field})
    if(NOT missing)
      string(APPEND rows ", .${field} = ${value}")
    endif()
  endforeach()
  string(APPEND rows "},\n")
endforeach()
file(GENERATE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/conventional_profiles.inc" CONTENT "${rows}")

add_library(aerodt_drone_conventional_runtime SHARED conventional_runtime.cpp ../drone_native/civil_instruments.cpp)
add_library(AeroDT::DroneConventionalRuntime ALIAS aerodt_drone_conventional_runtime)
target_link_libraries(aerodt_drone_conventional_runtime PRIVATE AeroDT::Simulation)
target_include_directories(aerodt_drone_conventional_runtime PRIVATE
  "${CMAKE_CURRENT_BINARY_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../drone_native"
  "${CMAKE_CURRENT_BINARY_DIR}/../drone_native")
set_target_properties(aerodt_drone_conventional_runtime PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/$<0:>"
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/$<0:>")
