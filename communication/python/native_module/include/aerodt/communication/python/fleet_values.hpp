#pragma once

// The aircraft of a day, and the catalogue of their airframes, as Python hands them over.

#include <pybind11/pybind11.h>

#include <cstdint>
#include <memory>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/rotation_dispatch.hpp"

namespace aerodt::communication::python {

// `int(value)`; a number beyond 64 bits is the largest or the smallest there is.
[[nodiscard]] inline std::int64_t Whole(pybind11::handle value) {
  const auto number = pybind11::reinterpret_steal<pybind11::object>(PyNumber_Long(value.ptr()));
  if (!number) throw pybind11::error_already_set();
  int beyond = 0;
  const std::int64_t whole = PyLong_AsLongLongAndOverflow(number.ptr(), &beyond);
  if (whole == -1 && PyErr_Occurred()) throw pybind11::error_already_set();
  return beyond == 0 ? whole : beyond < 0 ? INT64_MIN : INT64_MAX;
}

// {aircraft_id, vertiport, stand, seats, soc_pct, asset_id}; the last two and a stand need not be there.
[[nodiscard]] inline std::vector<models::FleetAircraft> FleetFrom(const pybind11::object& rows) {
  static const Key kAircraft("aircraft_id"), kVertiport("vertiport"), kStand("stand"), kSeats("seats"),
      kSoc("soc_pct"), kAsset("asset_id");
  const Items items(rows);
  std::vector<models::FleetAircraft> fleet;
  for (std::size_t i = 0; i < items.Size(); ++i) {
    models::FleetAircraft& aircraft = fleet.emplace_back();
    aircraft.place = {.aircraft_id = AnyText(Field(items[i], kAircraft)),
                      .vertiport = AnyText(Field(items[i], kVertiport)),
                      .stand = TextOrEmpty(FieldIf(items[i], kStand)),
                      .seats = Whole(Field(items[i], kSeats))};
    if (const pybind11::object soc = FieldIf(items[i], kSoc)) aircraft.soc_pct = Real(soc);
    aircraft.asset_id = TextOrEmpty(FieldIf(items[i], kAsset));
  }
  return fleet;
}

// `loader` is aam_fleet.fleet_catalog, which reads the files of the models when it is called first. Takes Python's lock when
// it is asked: a file is read without it. Any thread may ask, copy and let go of it.
[[nodiscard]] inline models::CatalogSource CatalogFrom(pybind11::object loader) {
  return [kept = std::make_shared<const HeldObject>(std::move(loader))] {
    const pybind11::gil_scoped_acquire locked;
    return std::shared_ptr<const models::FleetCatalog>(kept->Get()().cast<std::shared_ptr<models::FleetCatalog>>());
  };
}

}  // namespace aerodt::communication::python
