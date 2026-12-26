#pragma once

// The manners of a dict for a C++ class: a record or a table of records (record_view.hpp), a map of values (map_view.hpp).
//
// As long as methods of the engine are Python, one tick asks such an object thousands of times. pybind11 finds, checks and
// calls a bound function for every question, which takes 0.7 to 4 microseconds where a dict takes 0.04. The questions a dict
// answers itself (`[]`, `[]=`, `del`, `in`, `get`, `len`, `for`, `keys`, `values`, `items`) go straight into the type.
//
// AddDictBehaviour<Mapping>(type) takes the answers from a class with these functions, all of them static:
//
//   PyObject* Get(PyObject* self, PyObject* key)               a new reference; nullptr without an error: not there
//   bool Has(PyObject* self, PyObject* key)
//   void Set(PyObject* self, PyObject* key, PyObject* value)
//   bool Erase(PyObject* self, PyObject* key)                  false: not there
//   Py_ssize_t Size(PyObject* self)
//   pybind11::list Keys(PyObject* self), Values, Items         as they stand now: Python may change the mapping while it walks
//
// MapMapping gives them for any C++ map. Call AddDictBehaviour last: a `.def` of one of these names after it undoes its work.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <string>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::communication::python::detail {

// `raise KeyError(key)`, for a key that is a tuple as well.
inline void SetMissingKey(PyObject* key) {
  if (PyErr_Occurred()) return;
  if (const auto error = pybind11::reinterpret_steal<pybind11::object>(PyObject_CallOneArg(PyExc_KeyError, key)))
    PyErr_SetObject(PyExc_KeyError, error.ptr());
}

// A new reference as an object; the Python error when there is none.
[[nodiscard]] inline pybind11::object Checked(PyObject* made) {
  if (!made) throw pybind11::error_already_set();
  return pybind11::reinterpret_steal<pybind11::object>(made);
}

template <typename Mapping>
class DirectMapping {
 public:
  static PyObject* Subscript(PyObject* self, PyObject* key) {
    return Guarded<PyObject*>(nullptr, [&]() -> PyObject* {
      if (PyObject* const value = Mapping::Get(self, key)) return value;
      SetMissingKey(key);
      return nullptr;
    });
  }
  static int Assign(PyObject* self, PyObject* key, PyObject* value) {
    return Guarded(-1, [&] {
      if (value) {
        const pybind11::detail::loader_life_support temporaries;  // a dict on its way to a record
        Mapping::Set(self, key, value);
        return 0;
      }
      if (Mapping::Erase(self, key)) return 0;
      SetMissingKey(key);
      return -1;
    });
  }
  static Py_ssize_t Length(PyObject* self) {
    return Guarded<Py_ssize_t>(-1, [&] { return Mapping::Size(self); });
  }
  static int Contains(PyObject* self, PyObject* key) {
    return Guarded(-1, [&] { return static_cast<int>(Mapping::Has(self, key)); });
  }
  static PyObject* Walk(PyObject* self) {
    return Guarded<PyObject*>(nullptr, [&] { return PyObject_GetIter(Mapping::Keys(self).ptr()); });
  }

  // For objects of exactly this type. A Python class derived from it gets slots that call the methods by their names.
  static void Install(PyObject* type) {
    auto* const heap = reinterpret_cast<PyHeapTypeObject*>(type);
    static PyMethodDef methods[] = {
        {"get", reinterpret_cast<PyCFunction>(reinterpret_cast<void (*)()>(&GetOr)), METH_FASTCALL, nullptr},
        {"keys", &ListOf<&Mapping::Keys>, METH_NOARGS, nullptr},
        {"values", &ListOf<&Mapping::Values>, METH_NOARGS, nullptr},
        {"items", &ListOf<&Mapping::Items>, METH_NOARGS, nullptr}};
    for (auto& method : methods) {
      const auto descriptor = Checked(PyDescr_NewMethod(&heap->ht_type, &method));
      if (PyObject_SetAttrString(type, method.ml_name, descriptor.ptr()) != 0) throw pybind11::error_already_set();
    }
    heap->as_mapping.mp_subscript = &Subscript;
    heap->as_mapping.mp_ass_subscript = &Assign;
    heap->as_mapping.mp_length = &Length;
    heap->as_sequence.sq_length = &Length;
    heap->as_sequence.sq_contains = &Contains;
    heap->ht_type.tp_iter = &Walk;
    PyType_Modified(&heap->ht_type);
  }

 private:
  static PyObject* GetOr(PyObject* self, PyObject* const* given, Py_ssize_t count) {
    return Guarded<PyObject*>(nullptr, [&]() -> PyObject* {
      if (count < 1 || count > 2) throw pybind11::type_error("get expected 1 or 2 arguments, got " + std::to_string(count));
      if (PyObject* const value = Mapping::Get(self, given[0])) return value;
      if (PyErr_Occurred()) return nullptr;
      return Py_NewRef(count == 2 ? given[1] : Py_None);
    });
  }
  template <pybind11::list (*kList)(PyObject*)>
  static PyObject* ListOf(PyObject* self, PyObject*) {
    return Guarded<PyObject*>(nullptr, [&] { return kList(self).release().ptr(); });
  }
};

template <typename Mapping, typename Class>
void AddDictBehaviour(Class& type) {
  namespace py = pybind11;
  using Direct = DirectMapping<Mapping>;
  // The first six are for Python classes derived from this one, whose slots come here by name: `self[key]` would be endless.
  type.def("__getitem__", [](const py::object& self, const py::object& key) {
        return Checked(Direct::Subscript(self.ptr(), key.ptr()));
      })
      .def("__setitem__", [](const py::object& self, const py::object& key, const py::object& value) {
        if (Direct::Assign(self.ptr(), key.ptr(), value.ptr()) != 0) throw py::error_already_set();
      })
      .def("__delitem__", [](const py::object& self, const py::object& key) {
        if (Direct::Assign(self.ptr(), key.ptr(), nullptr) != 0) throw py::error_already_set();
      })
      .def("__contains__", [](const py::object& self, const py::object& key) { return Mapping::Has(self.ptr(), key.ptr()); })
      .def("__len__", [](const py::object& self) { return Mapping::Size(self.ptr()); })
      .def("__iter__", [](const py::object& self) { return Checked(Direct::Walk(self.ptr())); })
      .def("__reversed__", [](const py::object& self) {
        const py::list keys = Mapping::Keys(self.ptr());
        keys.attr("reverse")();
        return py::iter(keys);
      })
      .def("setdefault", [](py::object self, const py::object& key, const py::object& fallback) -> py::object {
        if (!self.contains(key)) self[key] = fallback;
        return self[key];
      }, py::arg("key"), py::arg("default") = py::none())
      .def("pop", [](const py::object& self, const py::object& key, const py::args& fallback) -> py::object {
        if (fallback.size() > 1) throw py::type_error("pop expected at most 2 arguments");
        if (!fallback.empty() && !Mapping::Has(self.ptr(), key.ptr())) return fallback[0];
        auto value = Checked(Direct::Subscript(self.ptr(), key.ptr()));
        Mapping::Erase(self.ptr(), key.ptr());
        return value;
      })
      .def("update", [](py::object self, const py::object& other, const py::kwargs& named) {
        if (!other.is_none()) {
          const py::dict entries(other);
          for (auto item : entries) self[item.first] = item.second;
        }
        for (auto item : named) self[item.first] = item.second;
      }, py::arg("other") = py::none())
      .def("__or__", [](const py::object& self, const py::object& other) {
        return py::dict(self).attr("__or__")(py::dict(other));
      }, py::is_operator())
      .def("__ror__", [](const py::object& self, const py::object& other) {
        return py::dict(other).attr("__or__")(py::dict(self));
      }, py::is_operator())
      .def("__repr__", [](const py::object& self) { return py::repr(py::dict(self)); })
      .def("__eq__", [](const py::object& self, const py::object& other) -> py::object {
        if (self.is(other)) return py::bool_(true);
        if (!py::hasattr(other, "keys")) return py::reinterpret_borrow<py::object>(Py_NotImplemented);
        return py::bool_(py::dict(self).equal(py::dict(other)));
      }, py::is_operator());
  type.attr("__hash__") = py::none();
  // isinstance(value, Mapping) keeps saying yes.
  py::module_::import("collections.abc").attr("MutableMapping").attr("register")(type);
  Direct::Install(type.ptr());
}

// ---- any C++ map -------------------------------------------------------------------------------

template <typename Map>
struct MapParts;
template <template <typename...> class Map, typename Key, typename Value, typename... Rules>
struct MapParts<Map<Key, Value, Rules...>> {
  using KeyType = Key;
  using ValueType = Value;
};

// OrderedMap has names of its own for what std::map and std::unordered_map can.
template <typename Key, typename Value, typename Hash, typename Equal>
Value* FindIn(foundation::records::OrderedMap<Key, Value, Hash, Equal>& map, const Key& key) {
  return map.Find(key);
}
template <typename Map>
typename Map::mapped_type* FindIn(Map& map, const typename Map::key_type& key) {
  const auto found = map.find(key);
  return found == map.end() ? nullptr : &found->second;
}
template <typename Key, typename Value, typename Hash, typename Equal>
void PutIn(foundation::records::OrderedMap<Key, Value, Hash, Equal>& map, const Key& key, Value value) {
  map.Set(key, std::move(value));
}
template <typename Map>
void PutIn(Map& map, const typename Map::key_type& key, typename Map::mapped_type value) {
  map.insert_or_assign(key, std::move(value));
}
template <typename Key, typename Value, typename Hash, typename Equal>
bool EraseFrom(foundation::records::OrderedMap<Key, Value, Hash, Equal>& map, const Key& key) {
  return map.Erase(key);
}
template <typename Map>
bool EraseFrom(Map& map, const typename Map::key_type& key) {
  return map.erase(key) != 0;
}

// `map[key] = value` with Python objects. What does not fit is a TypeError that shows it.
template <typename Map>
void PutInto(Map& map, const pybind11::handle& key, const pybind11::handle& value) {
  using Key = typename MapParts<Map>::KeyType;
  using Value = typename MapParts<Map>::ValueType;
  try {
    PutIn(map, key.cast<Key>(), value.cast<Value>());
  } catch (const pybind11::cast_error&) {
    PyErr_Format(PyExc_TypeError, "the entry %R: %R does not fit", key.ptr(), value.ptr());
    throw pybind11::error_already_set();
  }
}
template <typename Map>
void FillFrom(Map& map, const pybind11::object& given) {
  for (auto entry : pybind11::dict(given)) PutInto(map, entry.first, entry.second);
}

// `Place::Of(self)` is the map in a Python object.
template <typename Map, typename Place>
class MapMapping {
  using Key = typename MapParts<Map>::KeyType;
  using Value = typename MapParts<Map>::ValueType;
  using KeyCaster = pybind11::detail::make_caster<Key>;

 public:
  static PyObject* Get(PyObject* self, PyObject* key) {
    KeyCaster wanted;
    const Value* const value = Find(self, key, wanted);
    return value ? Give(*value).release().ptr() : nullptr;
  }
  static bool Has(PyObject* self, PyObject* key) {
    KeyCaster wanted;
    return Find(self, key, wanted) != nullptr;
  }
  static void Set(PyObject* self, PyObject* key, PyObject* value) { PutInto(Place::Of(self), key, value); }
  static bool Erase(PyObject* self, PyObject* key) {
    KeyCaster wanted;
    Value* const value = Find(self, key, wanted);
    if (!value) return false;
    // Let go of last: that can run Python code, and it may look at this map.
    [[maybe_unused]] const Value gone = std::move(*value);
    return EraseFrom(Place::Of(self), pybind11::detail::cast_op<const Key&>(wanted));
  }
  static Py_ssize_t Size(PyObject* self) { return static_cast<Py_ssize_t>(Place::Of(self).size()); }
  static pybind11::list Keys(PyObject* self) {
    return Collect(self, [](const auto& entry) -> pybind11::object { return pybind11::cast(entry.first); });
  }
  static pybind11::list Values(PyObject* self) {
    return Collect(self, [](const auto& entry) -> pybind11::object { return Give(entry.second); });
  }
  static pybind11::list Items(PyObject* self) {
    return Collect(self, [](const auto& entry) -> pybind11::object {
      return pybind11::make_tuple(entry.first, Give(entry.second));
    });
  }

 private:
  // A key of another kind is not there.
  static Value* Find(PyObject* self, PyObject* key, KeyCaster& wanted) {
    return wanted.load(key, true) ? FindIn(Place::Of(self), pybind11::detail::cast_op<const Key&>(wanted)) : nullptr;
  }
  template <typename Choose>
  static pybind11::list Collect(PyObject* self, Choose&& choose) {
    const Map& map = Place::Of(self);
    pybind11::list chosen(map.size());
    Py_ssize_t at = 0;
    for (const auto& entry : map) PyList_SET_ITEM(chosen.ptr(), at++, choose(entry).release().ptr());
    return chosen;
  }
};

}  // namespace aerodt::communication::python::detail
