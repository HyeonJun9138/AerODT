"""communication/python/processor_classes.py: fast and efficient processors, the size of the flying pool, pinned threads.

The record for test_recorded.py leaves out what depends on the processors of the computer at hand.
"""
import os

FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'


def computer(rng):
    """The CPU sets of some computer: hybrid or not, one group or two, processors with one or two threads, in any order."""
    rows, ident = [], 256
    kinds = rng.choice((((2, 8, 1), (1, 16, 0)), ((2, 8, 0),), ((1, 4, 0), (1, 4, 1), (2, 2, 2)), ((2, 1, 5), (1, 1, 3)), ()))
    for group in range(rng.choice((1, 1, 2))):
        logical = physical = 0
        for threads, count, efficiency in kinds:
            for _ in range(count):
                for _ in range(threads):
                    rows.append((ident, group, logical, physical, efficiency))
                    ident, logical = ident + 1, logical + 1
                physical += threads
    if rng.random() < .3:
        rng.shuffle(rows)
    if rows and rng.random() < .2:  # numbers that repeat, and one processor in two classes
        rows += [tuple(rng.choice((value, 0, 1)) for value in rng.choice(rows)) for _ in range(rng.randrange(1, 4))]
    return tuple(rows)


def cases(rng, count):
    if not FOR_THE_RECORD:
        yield 'host',
        yield 'pinned', 'fast'
        yield 'pinned', 'first'
    yield 'classes', None
    for ids in ((), None, [], ['not a number'], [None], 'text', [999999], (999999, 999998), [-1], [2.5], ['7'], 5, [[1]], {}, [2**40]):
        yield 'pin', ids
    while True:
        if rng.random() < .5:
            yield 'classes', computer(rng)
        else:
            yield ('counts', rng.choice((0, -3, 1, 2, 3, 4, 8, 10, 13, 16, 22, 24, 31, 32, 64, 128, rng.randrange(1, 300))),
                   rng.choice((None, None, 0, 1, 2, 3, 4, 12, 24, 64, rng.randrange(1, 65))), rng.choice((0, 0, 1, 2, 4, 8, 16, rng.randrange(0, 40))))


def run(case):
    from communication.python import processor_classes
    kind, *given = case
    if kind == 'host':
        return (processor_classes._cpu_sets(), processor_classes.performance_sets(), processor_classes.efficiency_sets())
    if kind == 'counts':
        return processor_classes.scenario_worker_counts(*given)
    if kind == 'classes':
        kept, processor_classes._cpu_sets = processor_classes._cpu_sets, lambda: given[0]
        try:
            return processor_classes.performance_sets(), processor_classes.efficiency_sets()
        finally:
            processor_classes._cpu_sets = kept
    import threading
    answers = []
    if kind == 'pin':
        thread = threading.Thread(target=lambda: answers.append(processor_classes.pin_current_thread(given[0])))
    else:
        rows = processor_classes._cpu_sets() or ()
        fast = processor_classes.performance_sets() or ((rows[0][0],),) if rows else ()
        wanted = [ident for unit in fast for ident in unit][:None if given[0] == 'fast' else 1]
        thread = threading.Thread(target=lambda: answers.extend((processor_classes.pin_current_thread(wanted), where_this_thread_runs(), wanted)))
    thread.start()
    thread.join()
    return answers


def where_this_thread_runs():
    """The CPU sets the calling thread was limited to, asked of Windows itself."""
    import ctypes
    import os
    if os.name != 'nt':
        return None
    kernel = ctypes.WinDLL('kernel32')
    kernel.GetCurrentThread.restype = ctypes.c_void_p
    ids, need = (ctypes.c_ulong * 256)(), ctypes.c_ulong(0)
    if not kernel.GetThreadSelectedCpuSets(ctypes.c_void_p(kernel.GetCurrentThread()), ids, 256, ctypes.byref(need)):
        return 'refused'
    return sorted(ids[:need.value])
