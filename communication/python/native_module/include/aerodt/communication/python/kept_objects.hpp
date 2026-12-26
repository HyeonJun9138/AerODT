#pragma once

// An object that keeps the Python objects of its parts, as the slots of a Python class did.
//
//   py::class_<Aircraft, std::shared_ptr<Aircraft>> type(module, "Aircraft", KeepsObjects<Aircraft>());
//   DefineKept(type, "hold", &Aircraft::hold);        // DefineAttribute of attributes.hpp for a std::shared_ptr of a record
//   DefineKeptList(type, "trail", &Aircraft::trail);  // DefineList of list_view.hpp for a list that is an object of its own
//
// `aircraft.flight` and `aircraft.energy` are asked for several times in a tick, for every aircraft. Nobody else in Python holds
// these records, so pybind11 would make their Python object anew at each read and take it apart again, which takes ten times as
// long as the read. Here the object stays until the member is another record, until Python writes the attribute or until the
// Python object of the owner goes. The C++ member alone counts, and the calculations know nothing of this.
//
// For an owner that somebody in Python holds (`engine.aircraft`). One whose own Python object is made anew at each look would
// keep nothing.

#include <pybind11/pybind11.h>

#include <memory>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/python_object.hpp"

namespace aerodt::communication::python {

namespace detail {

// The places lie behind the Python object of `Class`, one for each attribute that keeps something.
template <typename Class>
struct KeptPlaces {
  static constexpr Py_ssize_t kMost = 16;
  static inline Py_ssize_t begin = 0;
  static inline Py_ssize_t used = 0;

  static PyObject*& At(PyObject* self, Py_ssize_t place) {
    return reinterpret_cast<PyObject**>(reinterpret_cast<char*>(self) + begin)[place];
  }
  [[nodiscard]] static Py_ssize_t New() {
    if (begin == 0) pybind11::pybind11_fail("this class is not bound with KeepsObjects");
    if (used == kMost) pybind11::pybind11_fail("KeepsObjects has no place left");
    return used++;
  }
  // What was there goes last: that may run Python code, which may look at this very attribute.
  static void Put(PyObject* self, Py_ssize_t place, PyObject* kept) {
    PyObject* const before = std::exchange(At(self, place), Py_XNewRef(kept));
    Py_XDECREF(before);
  }
  static void Free(PyObject* self) {
    for (Py_ssize_t place = 0; place < used; ++place) Put(self, place, nullptr);
    pybind11::detail::pybind11_object_dealloc(self);
  }
};

template <typename Class, typename Owner, typename Part>
struct KeptAttribute {
  using Plain = std::remove_const_t<typename Part::element_type>;
  Attribute<Class, Owner, Part> attribute;
  Py_ssize_t place;

  static PyObject* Read(PyObject* self, void* attribute) {
    const auto& here = *static_cast<const KeptAttribute*>(attribute);
    return Guarded<PyObject*>(nullptr, [&]() -> PyObject* {
      const Part& part = ObjectIn<Class>(self, here.attribute.bound).*here.attribute.member;
      PyObject* const kept = KeptPlaces<Class>::At(self, here.place);
      if (part ? kept && &ObjectIn<Plain>(kept) == part.get() : !kept) return Py_NewRef(kept ? kept : Py_None);
      PyObject* const now = Give(part).release().ptr();
      KeptPlaces<Class>::Put(self, here.place, part ? now : nullptr);
      return now;
    });
  }
  static int Write(PyObject* self, PyObject* given, void* attribute) {
    auto& here = *static_cast<KeptAttribute*>(attribute);
    const int failed = Attribute<Class, Owner, Part>::Write(self, given, &here.attribute);
    if (failed == 0) KeptPlaces<Class>::Put(self, here.place, nullptr);
    return failed;
  }
};

template <typename Class, typename Owner, typename Item>
struct KeptList {
  using Items = std::vector<Item>;
  std::shared_ptr<Items> Owner::* member;
  const PyTypeObject* bound;
  Py_ssize_t place;

  static PyObject* Read(PyObject* self, void* list) {
    const auto& here = *static_cast<const KeptList*>(list);
    return Guarded<PyObject*>(nullptr, [&]() -> PyObject* {
      const std::shared_ptr<Items>& items = ObjectIn<Class>(self, here.bound).*here.member;
      PyObject* const kept = KeptPlaces<Class>::At(self, here.place);
      if (kept && &ObjectIn<ListView<Item>>(kept).Items() == items.get()) return Py_NewRef(kept);
      PyObject* const now = pybind11::cast(ListView<Item>(items, items.get())).release().ptr();
      KeptPlaces<Class>::Put(self, here.place, now);
      return now;
    });
  }
  static int Write(PyObject* self, PyObject* given, void* list) {
    const auto& here = *static_cast<const KeptList*>(list);
    return Guarded(-1, [&] {
      if (!given) throw pybind11::attribute_error("a list is emptied, not deleted");
      ObjectIn<Class>(self, here.bound).*here.member = std::make_shared<Items>(ItemsFrom<Item>(given));
      KeptPlaces<Class>::Put(self, here.place, nullptr);
      return 0;
    });
  }
};

}  // namespace detail

template <typename Class>
[[nodiscard]] pybind11::custom_type_setup KeepsObjects() {
  return pybind11::custom_type_setup([](PyHeapTypeObject* heap_type) {
    using Places = detail::KeptPlaces<Class>;
    PyTypeObject& type = heap_type->ht_type;
    Places::begin = type.tp_basicsize;
    type.tp_basicsize += Places::kMost * static_cast<Py_ssize_t>(sizeof(PyObject*));
    type.tp_dealloc = &Places::Free;
  });
}

template <typename Class, typename... Options, typename Owner, typename Part>
void DefineKept(pybind11::class_<Class, Options...>& type, const char* name, Part Owner::* member,
                Access access = Access::kReadWrite) {
  static_assert(kBoundClass<std::remove_const_t<typename Part::element_type>>,
                "only a record that is bound has a Python object to keep");
  using Here = detail::KeptAttribute<Class, Owner, Part>;
  const auto* const bound = reinterpret_cast<PyTypeObject*>(type.ptr());
  auto* const here = new Here{{name, member, bound, access == Access::kNeverNone}, detail::KeptPlaces<Class>::New()};
  detail::PutDescriptor(type, name, &Here::Read, access == Access::kRead ? nullptr : &Here::Write, here);
}
template <typename Class, typename... Options, typename Owner, typename Item>
void DefineKeptList(pybind11::class_<Class, Options...>& type, const char* name,
                    std::shared_ptr<std::vector<Item>> Owner::* member) {
  using Here = detail::KeptList<Class, Owner, Item>;
  const auto* const bound = reinterpret_cast<PyTypeObject*>(type.ptr());
  detail::PutDescriptor(type, name, &Here::Read, &Here::Write, new Here{member, bound, detail::KeptPlaces<Class>::New()});
}

}  // namespace aerodt::communication::python
