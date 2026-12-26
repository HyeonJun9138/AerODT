#include "aerodt/models/design_finding.hpp"

#include <utility>

namespace aerodt::models {

using foundation::records::Json;

Json DesignFinding::ToRecord() const {
  Json::List names;
  for (const std::string& id : ids) names.emplace_back(id);
  return Json::Object(
      {{"level", is_error ? "error" : "warning"}, {"code", code}, {"message", message}, {"ids", std::move(names)}});
}

}  // namespace aerodt::models
