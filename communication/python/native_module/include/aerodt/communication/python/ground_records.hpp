#pragma once

// The records of engine/contracts/ground_operations.hpp between Python and C++, for every binding that takes or gives them.
//
// Their Python classes are made in engine/contracts/bindings/ground_operations.cpp. A binding that uses this file names
// "ground_operations" among those that have to be loaded before it.

#include <pybind11/pybind11.h>

#include <memory>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/frozen_record.hpp"
#include "aerodt/engine/contracts/ground_operations.hpp"
#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"

namespace aerodt::communication::python {

// What Python code holds. A route leaves out a node that lies on the one before it; `path_m` and `sweep_m` keep it.
using GroundObservationObject = FrozenObject<engine::contracts::GroundObservation, 7>;
using GroundRouteProposalObject = FrozenObject<std::shared_ptr<const engine::contracts::GroundRouteProposal>, 10>;
using GroundRequestObject = FrozenObject<engine::contracts::GroundRequest, 11>;
using MovementAuthorityObject = FrozenObject<engine::contracts::MovementAuthority, 5>;

// ---- Python -> C++. An object of another class with the same fields is taken as well.

[[nodiscard]] std::vector<engine::contracts::GroundObservation> ToObservations(pybind11::handle source);
// Only those at one port: a caller hands over the whole fleet, and a few of it are there.
[[nodiscard]] std::vector<engine::contracts::GroundObservation> ToObservationsAt(pybind11::handle source,
                                                                                std::string_view vertiport_id);
[[nodiscard]] std::vector<engine::contracts::GroundRequest> ToRequests(pybind11::handle source);
// What somebody else's ground control offers and allows. A field it leaves out stays empty.
[[nodiscard]] std::shared_ptr<const engine::contracts::GroundRouteProposal> ToProposal(pybind11::handle source);
[[nodiscard]] engine::contracts::MovementAuthority ToAuthority(pybind11::handle source);
// The route along a path. The same path, as an object or by its values, is the same route.
[[nodiscard]] engine::contracts::SharedRoute ToRoute(pybind11::handle path);

// ---- C++ -> Python

[[nodiscard]] pybind11::object FromObservation(const engine::contracts::GroundObservation& observation);
[[nodiscard]] pybind11::object FromRequest(const engine::contracts::GroundRequest& request);
[[nodiscard]] pybind11::object FromProposal(const std::shared_ptr<const engine::contracts::GroundRouteProposal>& proposal);
[[nodiscard]] pybind11::object FromAuthority(const engine::contracts::MovementAuthority& authority);
[[nodiscard]] pybind11::tuple FromPoints(std::span<const engine::contracts::GroundPoint> points);
// The dicts in which a flight carries a proposed taxi route, and in which the engine offers a stand to an aircraft that has landed.
[[nodiscard]] pybind11::object FromTaxiRoute(const std::shared_ptr<const models::TaxiRoute>& route);
[[nodiscard]] pybind11::dict FromGateOffer(const engine::contracts::ArrivalGateOffer& offer);

// ---- Fields of a record that Python makes. Each puts a value into the form the record keeps, tuples for lists, and reads it.
// ValueError for a point without two coordinates, for a path without points and for a coordinate that is not finite.

// NaN for what is no number: a record refuses both with the same words.
[[nodiscard]] double TakeNumber(pybind11::handle value);
// Empty for None, 0 and an empty text. Any other value is known by its text.
[[nodiscard]] std::string TakeIdentifier(pybind11::handle value);
[[nodiscard]] engine::contracts::GroundPoint TakePoint(pybind11::object& point);
[[nodiscard]] std::vector<engine::contracts::GroundPoint> TakePath(pybind11::object& path);
[[nodiscard]] engine::contracts::SharedRoute TakeRoute(pybind11::object& path);

}  // namespace aerodt::communication::python
