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

if(AERODT_BUILD_TESTS)
  enable_testing()
endif()

add_subdirectory(foundation)
add_subdirectory(engine/contracts)
add_subdirectory(engine/simulation)
add_subdirectory(engine/runtime)
add_subdirectory(data)
add_subdirectory(solutions/aam/integrated_operations/mission)
add_subdirectory(platform/server/uam_native_demo)
add_subdirectory(platform/server/uam_flight_runner)
add_subdirectory(platform/server/uam_vehicle_probe)
add_subdirectory(platform/server/drone_native)
add_subdirectory(platform/server/drone_conventional)
