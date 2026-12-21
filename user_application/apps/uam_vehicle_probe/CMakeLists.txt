add_executable(aerodt_uam_vehicle_probe main.cpp)
target_link_libraries(aerodt_uam_vehicle_probe PRIVATE AeroDT::Runtime AeroDT::Data)
target_include_directories(aerodt_uam_vehicle_probe PRIVATE ${PROJECT_SOURCE_DIR})
if(AERODT_BUILD_TESTS)
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  add_test(NAME aerodt_front_tiltrotor_package
    COMMAND ${Python3_EXECUTABLE} ${PROJECT_SOURCE_DIR}/project_support/tools/validate_front_tiltrotor_package.py
      --probe $<TARGET_FILE:aerodt_uam_vehicle_probe>)
endif()
