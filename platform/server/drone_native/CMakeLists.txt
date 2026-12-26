find_package(Python3 REQUIRED COMPONENTS Interpreter)
set(packages "${PROJECT_SOURCE_DIR}/models/packages/vehicles/air")
set(compiler "${PROJECT_SOURCE_DIR}/models/compiler")

# The figures of the drones and of the runway aircraft (drone_conventional) as tables that their sources include.
set(tables "")
foreach(table drone_profiles pilot_response drone_instruments conventional_profiles runway_rotors)
  list(APPEND tables "${CMAKE_CURRENT_BINARY_DIR}/${table}.inc")
endforeach()
set(drone_models hex_pro vtol_pusher kp2_mini)
set(figures "${packages}/multirotor/aerodt_quadrotor/civil_profiles.json" "${packages}/civil_fixed_wing/1.0.0/profiles.json")
foreach(model IN LISTS drone_models)
  list(APPEND figures "${packages}/multirotor/${model}/model.json")
endforeach()
add_custom_command(OUTPUT ${tables} VERBATIM
  COMMAND "${Python3_EXECUTABLE}" "${compiler}/compile_civil_profiles.py" --output "${CMAKE_CURRENT_BINARY_DIR}"
  DEPENDS "${compiler}/compile_civil_profiles.py" ${figures})
add_custom_target(aerodt_civil_tables DEPENDS ${tables})

# The drones that are a model package of their own, each with its loader.
set(hex_pro_loader LoadCivilHexRuntimeConfig)
set(vtol_pusher_loader LoadCivilPusherRuntimeConfig)
set(kp2_mini_loader LoadKp2MiniRuntimeConfig)
set(airframes "")
foreach(model IN LISTS drone_models)
  set(package "${packages}/multirotor/${model}")
  set(generated "${CMAKE_CURRENT_BINARY_DIR}/${model}.cpp")
  add_custom_command(OUTPUT "${generated}" VERBATIM
    COMMAND "${Python3_EXECUTABLE}" "${compiler}/compile_uam_package.py" --package "${package}"
            --output "${generated}" --symbol "${${model}_loader}"
    DEPENDS "${compiler}/compile_uam_package.py" "${package}/manifest.jsonc" "${package}/model.json"
            "${package}/scene.jsonc" "${package}/sensors.jsonc")
  list(APPEND airframes "${generated}")
endforeach()

# The sensors on board and their record, shared with the runway aircraft.
add_library(aerodt_civil_instruments STATIC civil_instruments.cpp sensor_record.cpp)
add_library(AeroDT::CivilInstruments ALIAS aerodt_civil_instruments)
add_dependencies(aerodt_civil_instruments aerodt_civil_tables)
target_link_libraries(aerodt_civil_instruments PUBLIC AeroDT::Simulation)
target_include_directories(aerodt_civil_instruments
  PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include" PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")

# The flight model: linked into the extension that Python loads.
add_library(aerodt_civil_drone STATIC drone_runtime.cpp civil_drone.cpp ${airframes})
add_library(AeroDT::CivilDrone ALIAS aerodt_civil_drone)
add_dependencies(aerodt_civil_drone aerodt_civil_tables)
target_link_libraries(aerodt_civil_drone PUBLIC AeroDT::Runtime AeroDT::CivilInstruments)
target_include_directories(aerodt_civil_drone PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")

set_target_properties(aerodt_simulation aerodt_runtime aerodt_civil_instruments aerodt_civil_drone PROPERTIES
  POSITION_INDEPENDENT_CODE ON)

aerodt_calculations(drone_flights LIBRARIES AeroDT::CivilDrone)
