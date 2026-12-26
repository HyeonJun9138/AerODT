cmake_minimum_required(VERSION 3.24)

# One version for the whole product: the release base in simulation_host/release.py (the web app shows it with
# the patch the server counts on top of it).
file(STRINGS "${CMAKE_CURRENT_LIST_DIR}/platform/server/simulation_host/release.py" AERODT_RELEASE_BASE
  REGEX "^BASE = \"[0-9]+\\.[0-9]+\"")
string(REGEX REPLACE "^BASE = \"([0-9]+\\.[0-9]+)\".*" "\\1" AERODT_RELEASE_BASE "${AERODT_RELEASE_BASE}")
if(NOT AERODT_RELEASE_BASE MATCHES "^[0-9]+\\.[0-9]+$")
  message(FATAL_ERROR "No release base found in platform/server/simulation_host/release.py")
endif()

project(AeroDT VERSION ${AERODT_RELEASE_BASE}.0 LANGUAGES CXX)

option(AERODT_BUILD_TESTS "Build AeroDT unit tests" ON)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(MSVC)
  add_compile_options(/utf-8)
endif()

if(AERODT_BUILD_TESTS)
  enable_testing()
endif()

include(communication/python/native_module/registration.cmake)

# From the ground up: each folder may use those above it.
foreach(folder
    foundation
    engine/contracts
    models/packages/electric_lab
    models
    communication/external
    communication/python
    communication/web
    data/terrain
    data/simulation
    data/ingestion
    visualization
    engine/simulation
    engine/simulation/control/simple_flight
    engine/simulation/landing_assist
    engine/dynamics
    engine/dynamics/multirotor
    engine/dynamics/vdt
    engine/runtime
    engine/runtime/electric_lab
    engine/live_twin/kinematics
    engine/live_twin/domains/uam
    engine/live_twin/domains/aircraft
    engine/live_twin/domains/satellite
    engine/live_twin/composition
    data
    intelligence/prediction/uam
    solutions/satellite/mission_simulation
    solutions/satellite/verification/runtime
    solutions/satellite/orbit_design
    solutions/aam/aircraft_analysis/vehicle_twin
    solutions/aam/flight_simulation/mission
    solutions/aam/flight_simulation/landing_assist
    solutions/aam/aircraft_analysis
    solutions/aam/integrated_operations/stakeholders
    solutions/aam/integrated_operations/mission
    platform/server/uam_native_demo
    platform/server/uam_flight_runner
    platform/server/uam_vehicle_probe
    platform/server/drone_native
    platform/server/drone_conventional
    platform/server/web_dashboard/domains/uam/input
    communication/python/native_module)
  add_subdirectory(${folder})
endforeach()
