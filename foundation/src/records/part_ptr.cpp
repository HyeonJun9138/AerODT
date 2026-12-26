#include "aerodt/foundation/records/part_ptr.hpp"

namespace aerodt::foundation::records {

MissingPart::MissingPart(const std::type_info& part, std::string_view of) {
  std::string_view name = part.name();  // "struct aerodt::engine::simulation::Route", or whatever the compiler makes of it
  if (const auto at = name.rfind(':'); at != std::string_view::npos) name.remove_prefix(at + 1);
  text_ = "there is no " + std::string(name) + " here";
  if (!of.empty()) text_.append(": ").append(of);
}

void ThrowMissingPart(const std::type_info& part) { throw MissingPart(part); }

}  // namespace aerodt::foundation::records
