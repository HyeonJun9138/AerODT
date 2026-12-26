#pragma once

// What a charge depends on, read out of the dict of an energy profile without the rest of it.

#include <optional>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/models_uam_energy.hpp"

namespace aerodt::models::bindings {

// `target_pct` stands in for the target of the profile, which then need not have one.
[[nodiscard]] inline EnergyProfile ChargerFrom(py::handle profile, std::optional<double> target_pct = std::nullopt) {
  namespace python = communication::python;
  static const python::Key kTarget("charge_target_pct");
  static const python::NumberField<EnergyProfile> kCharger[] = {
      {python::Key("capacity_kwh"), &EnergyProfile::capacity_kwh},
      {python::Key("charge_efficiency"), &EnergyProfile::charge_efficiency},
      {python::Key("charger_kw"), &EnergyProfile::charger_kw},
      {python::Key("max_charge_c"), &EnergyProfile::max_charge_c},
      {python::Key("auxiliary_kw"), &EnergyProfile::auxiliary_kw},
      {python::Key("taper_end_fraction"), &EnergyProfile::taper_end_fraction},
      {python::Key("taper_start_pct"), &EnergyProfile::taper_start_pct}};
  EnergyProfile pack;
  pack.charge_target_pct = target_pct ? *target_pct : python::Real(python::Field(profile, kTarget));
  python::ReadNumbers(profile, kCharger, pack);
  return pack;
}

}  // namespace aerodt::models::bindings
