# Its tables and the sensors on board come from drone_native.
get_target_property(tables aerodt_civil_instruments BINARY_DIR)

# The flight model: linked into the extension that Python loads.
add_library(aerodt_runway_aircraft STATIC conventional_runtime.cpp runway_aircraft.cpp)
add_library(AeroDT::RunwayAircraft ALIAS aerodt_runway_aircraft)
add_dependencies(aerodt_runway_aircraft aerodt_civil_tables)
target_link_libraries(aerodt_runway_aircraft PUBLIC AeroDT::CivilInstruments)
target_include_directories(aerodt_runway_aircraft PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include" PRIVATE "${tables}")
set_target_properties(aerodt_runway_aircraft PROPERTIES POSITION_INDEPENDENT_CODE ON)

aerodt_calculations(runway_flights LIBRARIES AeroDT::RunwayAircraft)
