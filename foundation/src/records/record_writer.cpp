#include "aerodt/foundation/records/record_writer.hpp"

#include <string>
#include <utility>

namespace aerodt::foundation::records {

void RecordWriter::SetList(std::string_view name, std::span<const double> values) {
  Json::List list;
  list.reserve(values.size());
  for (const double value : values) list.emplace_back(value);
  Set(name, Json(std::move(list)));
}

void JsonWriter::Set(std::string_view name, Json value) { record_.Set(std::string(name), std::move(value)); }

void JsonWriter::SetTuple(std::string_view name, std::span<const double> values) { SetList(name, values); }

std::unique_ptr<RecordWriter> JsonWriter::Open(std::string_view name) {
  Json* found = record_.Find(name);
  if (found == nullptr || !found->IsRecord()) found = &record_.Set(std::string(name), Json::Object());
  return std::make_unique<JsonWriter>(found->AsRecord());
}

std::unique_ptr<RecordWriter> JsonWriter::Append(std::string_view name) {
  Json* found = record_.Find(name);
  if (found == nullptr || !found->IsList()) found = &record_.Set(std::string(name), Json::Array());
  return std::make_unique<JsonWriter>(found->AsList().emplace_back(Json::Object()).AsRecord());
}

}  // namespace aerodt::foundation::records
