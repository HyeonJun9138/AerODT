#pragma once

// The runnable mission-conditioned baseline, separate from delivered networks.
// Its entry in the model library, with the texts for the page, is in models/uam_intent_model.py.

#include <string_view>

namespace aerodt::models {

inline constexpr std::string_view kUamIntentModelId = "uam_mission_kinematic_v1";
inline constexpr std::string_view kUamIntentModelLabel = "임무와 비행 단계 예측";

}  // namespace aerodt::models
