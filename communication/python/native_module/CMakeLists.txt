# Added last: every folder has registered its bindings by then.
if(NOT AERODT_BUILD_PYTHON)
  return()
endif()

file(GLOB shared CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp")
file(GLOB checks CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/bindings/*_checks.cpp")
foreach(check IN LISTS checks)
  cmake_path(GET check STEM submodule)
  aerodt_python_binding(${submodule} SOURCES "${check}" CHECKS_ONLY)
endforeach()

find_package(Python3 3.12 EXACT REQUIRED COMPONENTS Interpreter Development.Module)
get_property(binding_sources GLOBAL PROPERTY AERODT_PYTHON_SOURCES)
get_property(binding_libraries GLOBAL PROPERTY AERODT_PYTHON_LIBRARIES)
list(REMOVE_DUPLICATES binding_sources)
list(REMOVE_DUPLICATES binding_libraries)

Python3_add_library(aerodt_native MODULE WITH_SOABI ${shared} ${binding_sources})
target_include_directories(aerodt_native PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_include_directories(aerodt_native SYSTEM PRIVATE ${PROJECT_SOURCE_DIR}/third_party/pybind11/include)
target_link_libraries(aerodt_native PRIVATE ${binding_libraries})
aerodt_exact_arithmetic(aerodt_native)
set_target_properties(aerodt_native PROPERTIES
  CXX_VISIBILITY_PRESET hidden
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/python"
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/python"
)
