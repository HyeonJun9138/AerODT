#pragma once

// Python values <-> records::Json and records::OrderedMap.
//
// Json takes None, bool, int, float (and numpy scalars), str, list, tuple and any mapping
// with text keys. It gives back None, bool, int, float, str, list and dict: a tuple comes
// back as a list, so a function whose result was a tuple returns a typed std::tuple.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <map>
#include <memory>
#include <optional>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"

namespace aerodt::communication::python {

// RecursionError for values inside one another beyond any that is meant. Python's own json module gives up as well; without
// a limit the stack would end, and the program with it, here or later where the value is copied, written or thrown away.
[[nodiscard]] foundation::records::Json ToJson(pybind11::handle source);
// For another reader that walks down by itself: `depth` is 0 for the outermost value.
void CheckDepth(int depth);
[[nodiscard]] pybind11::object FromJson(const foundation::records::Json& value);

// True for a class whose Python object holds or points at the C++ object itself (py::class_), false for what is converted.
template <typename Value>
inline constexpr bool kBoundClass =
    std::is_base_of_v<pybind11::detail::type_caster_generic, pybind11::detail::make_caster<Value>>;
template <typename Value>
inline constexpr bool kBoundClass<std::shared_ptr<Value>> = false;

// True when such an object lies inside the value: Python would point into a place that is emptied, moved or written over.
template <typename Value>
inline constexpr bool kPointsInside = kBoundClass<Value>;
template <typename Value>
inline constexpr bool kPointsInside<std::optional<Value>> = kPointsInside<Value>;
template <typename Value, typename Allocator>
inline constexpr bool kPointsInside<std::vector<Value, Allocator>> = kPointsInside<Value>;
template <typename Key, typename Value, typename... Rules>
inline constexpr bool kPointsInside<std::map<Key, Value, Rules...>> = kPointsInside<Value>;
template <typename Key, typename Value, typename... Rules>
inline constexpr bool kPointsInside<std::unordered_map<Key, Value, Rules...>> = kPointsInside<Value>;
template <typename Key, typename Value, typename Hash, typename Equal>  // a table of shared records is a bound class itself
inline constexpr bool kPointsInside<foundation::records::OrderedMap<Key, Value, Hash, Equal>> =
    kBoundClass<foundation::records::OrderedMap<Key, Value, Hash, Equal>> || kPointsInside<Value>;

}  // namespace aerodt::communication::python

namespace pybind11::detail {

template <>
struct type_caster<aerodt::foundation::records::Json> {
  PYBIND11_TYPE_CASTER(aerodt::foundation::records::Json, const_name("Any"));

  bool load(handle source, bool) {
    value = aerodt::communication::python::ToJson(source);
    return true;
  }
  static handle cast(const aerodt::foundation::records::Json& source, return_value_policy, handle) {
    return aerodt::communication::python::FromJson(source).release();
  }
};

// A record nobody changes and many hold (an event of the day): one dict for everybody who asks, see shared_face.hpp.
template <>
struct type_caster<std::shared_ptr<const aerodt::foundation::records::Json>> {
  using Shared = std::shared_ptr<const aerodt::foundation::records::Json>;
  PYBIND11_TYPE_CASTER(Shared, const_name("Any"));

  bool load(handle source, bool) {
    value = std::make_shared<const aerodt::foundation::records::Json>(aerodt::communication::python::ToJson(source));
    return true;
  }
  static handle cast(const Shared& source, return_value_policy, handle) {
    namespace python = aerodt::communication::python;
    return python::SharedFace(source, [&] { return python::FromJson(*source); }).release();
  }
};

// A dict in and out, in its own order.
template <typename Key, typename Value, typename Hash, typename Equal>
struct type_caster<aerodt::foundation::records::OrderedMap<Key, Value, Hash, Equal>> {
  using Map = aerodt::foundation::records::OrderedMap<Key, Value, Hash, Equal>;
  using KeyCaster = make_caster<Key>;
  using ValueCaster = make_caster<Value>;
  PYBIND11_TYPE_CASTER(Map, const_name("dict[") + KeyCaster::name + const_name(", ") + ValueCaster::name +
                                const_name("]"));

  bool load(handle source, bool convert) {
    if (!isinstance<dict>(source)) return false;
    value.Clear();
    for (auto item : reinterpret_borrow<dict>(source)) {
      KeyCaster key;
      ValueCaster entry;
      if (!key.load(item.first.ptr(), convert) || !entry.load(item.second.ptr(), convert)) return false;
      value.Set(cast_op<Key&&>(std::move(key)), cast_op<Value&&>(std::move(entry)));
    }
    return true;
  }
  template <typename Source>
  static handle cast(Source&& source, return_value_policy policy, handle parent) {
    dict result;
    for (auto&& entry : source) {
      auto key = reinterpret_steal<object>(KeyCaster::cast(entry.first, policy, parent));
      auto item = reinterpret_steal<object>(ValueCaster::cast(entry.second, policy, parent));
      if (!key || !item) return handle();
      result[std::move(key)] = std::move(item);
    }
    return result.release();
  }
};

// A table of shared records is a live object (BindTable in record_view.hpp), not a dict copied at the border. This stands here
// and not there, because every file that sees the general rule above has to see the exception as well.
template <typename Key, typename Value, typename Hash, typename Equal>
struct type_caster<aerodt::foundation::records::OrderedMap<Key, std::shared_ptr<Value>, Hash, Equal>>
    : type_caster_base<aerodt::foundation::records::OrderedMap<Key, std::shared_ptr<Value>, Hash, Equal>> {};

// Whatever the std::shared_ptr of it is converted by. None is null.
template <typename Value>
struct type_caster<aerodt::foundation::records::PartPtr<Value>> {
  using Shared = std::shared_ptr<Value>;
  PYBIND11_TYPE_CASTER(aerodt::foundation::records::PartPtr<Value>, make_caster<Shared>::name);

  bool load(handle source, bool convert) {
    make_caster<Shared> inner;
    if (!inner.load(source, convert)) return false;
    value = cast_op<Shared&>(inner);
    return true;
  }
  static handle cast(const Shared& part, return_value_policy policy, handle parent) {
    return make_caster<Shared>::cast(part, policy, parent);
  }
};

}  // namespace pybind11::detail
