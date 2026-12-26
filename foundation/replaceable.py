"""Python side of the methods of a C++ object that may be replaced (communication/python/replaceable.hpp).

    class ScenarioEngine(ReplaceableMethods, _native.ScenarioEngine):
        def __init__(self, schedule, *, vertiports, on_prepare=None, ...):
            super().__init__(schedule, vertiports=vertiports, ...)      # stores, calls no method
            self._use_methods_of_class()                                 # from here on C++ reaches the methods below
            self._set_out(on_prepare)                                    # the work, which reaches the methods below
            self._no_new_attributes()

Tests and studies replace methods on the class before they make an engine, therefore the call of `_use_methods_of_class`. A
method replaced on the class later is not seen by engines that exist; replace it on the object.
"""


def _function(method):
    return getattr(method, '__func__', method)


def _refusal(cls, name):
    return AttributeError(f'{cls.__name__}.{name} cannot be replaced: C++ would go on asking its own method. '
                          'Make it virtual and bind it with DefineReplaceable.')


def refuse_replaced(cls):
    """For a class whose objects C++ makes and asks by itself: a function put on it in Python would change nothing."""
    for base in cls.__mro__:
        for name, value in vars(base).items():
            if not name.startswith('__') and callable(value) and type(value).__name__ != 'instancemethod':
                raise _refusal(cls, name)


class ReplaceableMethods:
    """Placed before the native class in the bases: a function set on the object also reaches the C++ callers."""

    def _use_methods_of_class(self):
        """Tells C++ which methods the class has of its own. One that C++ would never ask is an error, not a study that changes
        nothing: a function put on the class, or a method of a derived class. Only the class of the program itself, the one with
        ReplaceableMethods in its bases, may hide a method of C++ from Python callers."""
        cls = type(self)
        order = cls.__mro__
        native = order[order.index(ReplaceableMethods) + 1:]
        for base in order[:order.index(ReplaceableMethods)]:
            for name, value in vars(base).items():
                if name.startswith('__') or name in self._replaceable_names or not callable(value):
                    continue
                if ReplaceableMethods in base.__bases__ and getattr(value, '__qualname__', None) == f'{base.__qualname__}.{name}':
                    continue
                hidden = next((vars(other)[name] for other in native if name in vars(other)), None)
                if type(hidden).__name__ == 'instancemethod' and value is not hidden:  # what pybind11 makes of .def
                    raise _refusal(cls, name)
        super()._use_methods_of_class()

    def _no_new_attributes(self):
        """From here on a name that neither the class nor the object knows is an error. A test that empties a memo by its name
        must notice when that memo has become a member of the C++ class: an ordinary Python object would take the name and
        change nothing."""
        self.__dict__['_known'] = frozenset(self.__dict__)

    def __setattr__(self, name, value):
        if name not in getattr(self, '_replaceable_names', ()):
            known = self.__dict__.get('_known')
            if known is not None and name not in known and not hasattr(type(self), name):
                raise AttributeError(f'{type(self).__name__!r} object has no attribute {name!r}')
            if callable(value) and type(getattr(type(self), name, None)).__name__ == 'instancemethod':
                raise _refusal(type(self), name)
            super().__setattr__(name, value)
        elif getattr(value, '__self__', None) is self and _function(getattr(type(self), name)) is _function(value):
            # Its own method put back, the way monkeypatch undoes a replacement.
            if name in self.__dict__:
                del self.__dict__[name]
            self._restore(name)
        else:
            super().__setattr__(name, value)
            self._replace(name, value)

    def __delattr__(self, name):
        super().__delattr__(name)
        if name in getattr(self, '_replaceable_names', ()):
            self._restore(name)

    def _restore(self, name):
        self._replace(name, None)
        self._use_methods_of_class()
        for other, function in list(self.__dict__.items()):  # another thread may set an attribute meanwhile
            if other in self._replaceable_names:
                self._replace(other, function)
