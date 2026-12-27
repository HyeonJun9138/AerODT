# How a calculation written in C++ becomes one extension module that Python imports.
#
#   aerodt_calculations(<name> [LIBRARIES <targets>...] [TESTS <names>...])
#     The calculations of the folder whose CMakeLists.txt calls it, without a list of files to keep:
#       src/       each source that no other target of the folder names goes into the library aerodt_<name> (AeroDT::<Name>)
#       include/   its headers, for whoever links the library
#       bindings/  each file becomes the submodule `aerodt_native.<file name>`; those called *_checks exist for the tests
#     LIBRARIES are the folders whose headers these files include. A new file is seen by the next build.
#     Each of TESTS stands in tests/<name>_test.cpp and becomes the test aerodt_<name>_tests of a build with tests.
#
#   aerodt_exact_arithmetic(<target>)
#     Compiles a library so that its floating point results do not depend on the
#     optimiser: no fused operations, no reordering.
#
#   aerodt_python_binding(<name> SOURCES <binding.cpp>... LIBRARIES <targets>... [CHECKS_ONLY])
#     Adds `aerodt_native.<name>` for a library with a list of its own. The sources use
#     AERODT_PYTHON_BINDING(<name>) from <aerodt/communication/python/binding.hpp>.
#     CHECKS_ONLY keeps a submodule that exists for tests out of a build without tests.
#
# tools/build_calculation.py builds an extension with one of the submodules, for whoever writes it.

option(AERODT_BUILD_PYTHON "Build the extension module that Python loads" ON)
define_property(GLOBAL PROPERTY AERODT_PYTHON_SOURCES BRIEF_DOCS "Binding sources" FULL_DOCS "Binding sources")
define_property(GLOBAL PROPERTY AERODT_PYTHON_LIBRARIES BRIEF_DOCS "Bound libraries" FULL_DOCS "Bound libraries")

function(aerodt_exact_arithmetic target)
  if(MSVC)
    target_compile_options(${target} PRIVATE /fp:precise /bigobj)
  else()
    target_compile_options(${target} PRIVATE -ffp-contract=off -fno-fast-math)
    set_target_properties(${target} PROPERTIES POSITION_INDEPENDENT_CODE ON)
  endif()
endfunction()

function(aerodt_python_binding name)
  cmake_parse_arguments(BINDING "CHECKS_ONLY" "" "SOURCES;LIBRARIES" ${ARGN})
  if(BINDING_UNPARSED_ARGUMENTS OR NOT BINDING_SOURCES)
    message(FATAL_ERROR "aerodt_python_binding(${name}): give SOURCES")
  endif()
  if(NOT AERODT_BUILD_PYTHON OR (BINDING_CHECKS_ONLY AND NOT AERODT_BUILD_TESTS))
    return()
  endif()
  foreach(source IN LISTS BINDING_SOURCES)
    cmake_path(ABSOLUTE_PATH source BASE_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" NORMALIZE)
    set_property(GLOBAL APPEND PROPERTY AERODT_PYTHON_SOURCES "${source}")
  endforeach()
  set_property(GLOBAL APPEND PROPERTY AERODT_PYTHON_LIBRARIES ${BINDING_LIBRARIES})
endfunction()

function(aerodt_calculations name)
  cmake_parse_arguments(FOLDER "" "" "LIBRARIES;TESTS" ${ARGN})
  if(FOLDER_UNPARSED_ARGUMENTS)
    message(FATAL_ERROR "aerodt_calculations(${name}): only LIBRARIES and TESTS may follow the name")
  endif()
  set(folder "${CMAKE_CURRENT_SOURCE_DIR}")
  file(GLOB_RECURSE sources CONFIGURE_DEPENDS "${folder}/src/*.cpp")
  file(GLOB bindings CONFIGURE_DEPENDS "${folder}/bindings/*.cpp")
  get_property(targets DIRECTORY PROPERTY BUILDSYSTEM_TARGETS)
  foreach(target IN LISTS targets)
    get_target_property(named ${target} SOURCES)
    foreach(source IN LISTS named)
      cmake_path(ABSOLUTE_PATH source BASE_DIRECTORY "${folder}" NORMALIZE)
      list(REMOVE_ITEM sources "${source}")
    endforeach()
  endforeach()

  string(REPLACE "_" ";" words "${name}")
  set(alias "")
  foreach(word IN LISTS words)
    string(SUBSTRING "${word}" 0 1 first)
    string(SUBSTRING "${word}" 1 -1 rest)
    string(TOUPPER "${first}" first)
    string(APPEND alias "${first}${rest}")
  endforeach()
  if(sources)
    add_library(aerodt_${name} STATIC ${sources})
    target_link_libraries(aerodt_${name} PUBLIC ${FOLDER_LIBRARIES})
    target_include_directories(aerodt_${name} PUBLIC "$<BUILD_INTERFACE:${folder}/include>")
    aerodt_exact_arithmetic(aerodt_${name})
  else()  # everything stands in its headers and bindings
    add_library(aerodt_${name} INTERFACE)
    target_link_libraries(aerodt_${name} INTERFACE ${FOLDER_LIBRARIES})
    target_include_directories(aerodt_${name} INTERFACE "$<BUILD_INTERFACE:${folder}/include>")
  endif()
  add_library(AeroDT::${alias} ALIAS aerodt_${name})

  foreach(binding IN LISTS bindings)
    cmake_path(GET binding STEM submodule)
    if(submodule MATCHES "_checks$")
      aerodt_python_binding(${submodule} SOURCES "${binding}" LIBRARIES AeroDT::${alias} CHECKS_ONLY)
    else()
      aerodt_python_binding(${submodule} SOURCES "${binding}" LIBRARIES AeroDT::${alias})
    endif()
  endforeach()

  if(AERODT_BUILD_TESTS)
    foreach(test IN LISTS FOLDER_TESTS)
      add_executable(aerodt_${test}_tests "${folder}/tests/${test}_test.cpp")
      target_link_libraries(aerodt_${test}_tests PRIVATE AeroDT::${alias})
      add_test(NAME aerodt_${test}_tests COMMAND aerodt_${test}_tests)
    endforeach()
  endif()
endfunction()
