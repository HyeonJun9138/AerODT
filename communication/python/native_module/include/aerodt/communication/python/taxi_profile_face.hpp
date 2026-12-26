#pragma once

// How a taxi is driven (models/ground_motion.hpp) is a plain dict to Python. It is the same dict as long as the profile
// lives; the empty one counts as none.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline pybind11::object ProfileFace(const std::shared_ptr<const models::GroundMotionProfile>& profile) {
  return SharedFace(profile, [&] { return FromJson(profile->ToRecord()); });
}

[[nodiscard]] inline std::shared_ptr<const models::GroundMotionProfile> ProfileFrom(const pybind11::object& given) {
  if (given.is_none() || (pybind11::isinstance<pybind11::dict>(given) && pybind11::len(given) == 0)) return nullptr;
  return std::make_shared<const models::GroundMotionProfile>(models::GroundMotionProfile::FromRecord(ToJson(given)));
}

}  // namespace aerodt::communication::python
