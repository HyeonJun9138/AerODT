"""The Python reference with plain loops where it calls BLAS and LAPACK.

`a @ b`, `np.linalg.inv`, `norm` and `solve` end in kernels chosen by the processor (fused multiply-add, blocks of 4 or 8),
so their last bits are not the same on every computer and cannot be a contract. The C++ adds plainly: left to right,
starting from 0.0. To compare it bit for bit, the reference is compiled once more with the same plain loops in place of
those calls. Everything else stays as it is, file name and line numbers included.

    LOOPS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'plain_loops.py'))     in a file of cases/
    LOOPS['install']('engine.dynamics.multirotor.plant', ...)                               before the modules are imported

On the side that has the C++ `install` does nothing; PLAIN_LOOPS=both puts the loops into both sides, for the comparison
of Python with Python before a calculation is moved. How far a flight with these loops is from the original one is written
in the ledger of the calculation.
"""
import ast
import importlib.machinery
import os
import sys

import numpy as np


def dot(a, b):
    total = 0.0
    for x, y in zip(np.asarray(a, float).tolist(), np.asarray(b, float).tolist(), strict=True):
        total += x * y
    return np.float64(total)


def product(a, b):
    """`a @ b` for vectors and matrices."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    if a.ndim == 1 and b.ndim == 1:
        return dot(a, b)
    rows, columns = a if a.ndim == 2 else a[None], b if b.ndim == 2 else b[:, None]
    if rows.shape[1] != columns.shape[0]:
        raise ValueError(f'matmul: {a.shape} and {b.shape} do not fit')
    total = np.zeros((rows.shape[0], columns.shape[1]))
    for k in range(rows.shape[1]):
        total = total + rows[:, k, None] * columns[None, k]
    return total[0] if a.ndim == 1 else total[:, 0] if b.ndim == 1 else total


def norm(vector):
    return np.sqrt(dot(vector, vector))


def solve(matrix, right):
    """Gauss elimination with row exchange, as LAPACK's unblocked `getf2` and `getrs` do it: the column below the pivot
    and the back substitution are multiplied by the pivot's reciprocal."""
    a, b = np.array(matrix, float).tolist(), np.array(right, float)
    single = b.ndim == 1
    b = (b[:, None] if single else b).tolist()
    n, wide = len(a), range(len(b[0]) if b else 0)
    for k in range(n):
        pivot = k
        for i in range(k + 1, n):
            if abs(a[i][k]) > abs(a[pivot][k]):
                pivot = i
        if a[pivot][k] == 0.0:
            raise np.linalg.LinAlgError('Singular matrix')
        a[k], a[pivot], b[k], b[pivot] = a[pivot], a[k], b[pivot], b[k]
        reciprocal = 1.0 / a[k][k]
        for i in range(k + 1, n):
            factor = a[i][k] * reciprocal
            for j in range(k + 1, n):
                a[i][j] -= factor * a[k][j]
            for j in wide:
                b[i][j] -= factor * b[k][j]
    for k in reversed(range(n)):
        reciprocal = 1.0 / a[k][k]
        for j in wide:
            b[k][j] *= reciprocal
            for i in range(k):
                b[i][j] -= b[k][j] * a[i][k]
    answer = np.array(b, float)
    return answer[:, 0] if single else answer


def inverse(matrix):
    return solve(matrix, np.eye(len(matrix)))


INSTEAD = {'inv': 'inverse', 'norm': 'norm', 'solve': 'solve'}


class _Rewrite(ast.NodeTransformer):
    def visit_BinOp(self, node):
        self.generic_visit(node)
        if not isinstance(node.op, ast.MatMult):
            return node
        return ast.copy_location(ast.Call(ast.Name('_plain_product', ast.Load()), [node.left, node.right], []), node)

    def visit_Attribute(self, node):
        self.generic_visit(node)
        if isinstance(node.value, ast.Attribute) and node.value.attr == 'linalg' and node.attr in INSTEAD:
            return ast.copy_location(ast.Name('_plain_' + INSTEAD[node.attr], ast.Load()), node)
        return node


class _Loader(importlib.machinery.SourceFileLoader):
    LOOPS = dict(_plain_product=product, _plain_inverse=inverse, _plain_norm=norm, _plain_solve=solve)

    @staticmethod
    def rewritten(tree):
        return ast.fix_missing_locations(_Rewrite().visit(tree))

    def get_code(self, fullname):
        path = self.get_filename(fullname)
        return compile(self.rewritten(ast.parse(self.get_data(path), path)), path, 'exec')

    def exec_module(self, module):
        module.__dict__.update(self.LOOPS)
        super().exec_module(module)


class _Finder:
    def __init__(self, names):
        self.names = set(names)

    def find_spec(self, fullname, path=None, target=None):
        if fullname not in self.names:
            return None
        spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
        if spec is not None:
            spec.loader = _Loader(spec.loader.name, spec.loader.path)
        return spec


def is_reference():
    """Whether the program under test is the Python reference (it has no C++ to load)."""
    try:
        from foundation.native import load  # noqa: F401
    except ImportError:
        return True
    return False


def install(*names):
    """Let these modules of the reference be imported with plain loops."""
    if not is_reference() and os.environ.get('PLAIN_LOOPS') != 'both':
        return
    early = [name for name in names if name in sys.modules]
    if early:
        raise RuntimeError(f'imported before the loops were put in: {early}')
    sys.meta_path.insert(0, _Finder(names))
