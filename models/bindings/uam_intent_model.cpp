#include "aerodt/models/uam_intent_model.hpp"

#include "aerodt/communication/python/binding.hpp"

AERODT_PYTHON_BINDING(uam_intent_model) {
  module.attr("MODEL_ID") = aerodt::models::kUamIntentModelId;
  module.attr("LABEL") = aerodt::models::kUamIntentModelLabel;
}
