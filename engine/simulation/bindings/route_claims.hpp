#pragma once

// Claims on calendars as Python has them: (calendar, offset_s, duration_s, direction, gap_s, reason).

#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/route_airspace.hpp"

namespace aerodt::engine::simulation::bindings {

// `owner` is the Python object whose calendars these are.
[[nodiscard]] inline py::list ClaimRecords(const std::vector<ReservationClaim>& claims, const py::handle& owner) {
  py::list records;
  for (const ReservationClaim& claim : claims)
    records.append(py::make_tuple(py::cast(claim.calendar, py::return_value_policy::reference_internal, owner), claim.offset_s,
                                  claim.duration_s, claim.direction, claim.gap_s, NameOf(claim.reason)));
  return records;
}

[[nodiscard]] inline std::vector<ReservationClaim> ClaimsFrom(const py::iterable& records) {
  std::vector<ReservationClaim> claims;
  for (const py::handle item : records) {
    const auto record = item.cast<py::tuple>();
    const auto name = record[5].cast<std::string>();
    const auto reason = WaitReasonNamed(name);
    if (!reason) throw py::value_error("not a reason to wait: " + name);
    claims.push_back({record[0].cast<ReservationCalendar*>(), record[1].cast<double>(), record[2].cast<double>(),
                      record[3].cast<int>(), record[4].cast<double>(), *reason});
  }
  return claims;
}

}  // namespace aerodt::engine::simulation::bindings
