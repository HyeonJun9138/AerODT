add_library(aerodt_contracts INTERFACE)
add_library(AeroDT::Contracts ALIAS aerodt_contracts)

target_include_directories(aerodt_contracts INTERFACE
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
)
target_link_libraries(aerodt_contracts INTERFACE AeroDT::Foundation)

aerodt_calculations(contract_records LIBRARIES
  AeroDT::Contracts
  AeroDT::Foundation
)
