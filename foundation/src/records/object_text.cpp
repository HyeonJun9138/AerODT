#include "aerodt/foundation/records/object_text.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::records {

void AppendRealText(std::string& text, double value) {
  if (std::isfinite(value)) {
    numeric::AppendShortestText(text, value);
  } else {
    text += std::isnan(value) ? "NaN" : value < 0 ? "-Infinity" : "Infinity";
  }
}

}  // namespace aerodt::foundation::records
