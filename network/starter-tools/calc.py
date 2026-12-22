"""Arithmetic without eval: only numbers, operators and the functions listed here."""
import ast
import math
import operator
import statistics
import sys
from fractions import Fraction

OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
       ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.USub: operator.neg, ast.UAdd: operator.pos}
NAMES = {"pi": math.pi, "e": math.e}
FUNCS = {"sqrt": math.sqrt, "log": math.log, "log10": math.log10, "log2": math.log2, "exp": math.exp, "sin": math.sin,
         "cos": math.cos, "tan": math.tan, "abs": abs, "floor": math.floor, "ceil": math.ceil, "round": round,
         "min": min, "max": max, "sum": lambda *a: sum(a), "mean": lambda *a: statistics.mean(a),
         "median": lambda *a: statistics.median(a), "stdev": lambda *a: statistics.stdev(a)}


def value(n):
    if isinstance(n, ast.Constant) and type(n.value) in (int, float):
        return Fraction(repr(n.value)) if isinstance(n.value, float) else Fraction(n.value)
    if isinstance(n, ast.Name) and n.id in NAMES:
        return NAMES[n.id]
    if isinstance(n, ast.UnaryOp) and type(n.op) in OPS:
        return OPS[type(n.op)](value(n.operand))
    if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Pow):
        a, b = value(n.left), value(n.right)
        if abs(b) > 1000:
            raise ValueError("that power is too large")
        return a ** b
    if isinstance(n, ast.BinOp) and type(n.op) in OPS:
        return OPS[type(n.op)](value(n.left), value(n.right))
    if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in FUNCS and not n.keywords:
        args = [value(a) for a in n.args]
        if n.func.id == "round" and len(args) == 2:
            args[1] = int(args[1])
        return FUNCS[n.func.id](*args)
    raise ValueError("only numbers, + - * / // % ** and " + ", ".join(FUNCS))


def show(v):
    if isinstance(v, Fraction):
        if v.denominator == 1:
            return str(v.numerator)
        return f"{float(v):.12g} (exactly {v.numerator}/{v.denominator})" if v.denominator < 10 ** 6 else f"{float(v):.12g}"
    return f"{v:.12g}" if isinstance(v, float) else str(v)


bad = 0
for line in sys.stdin.read().splitlines():
    line = line.strip()
    if not line:
        continue
    try:
        print(f"{line} = {show(value(ast.parse(line.replace('^', '**'), mode='eval').body))}")
    except Exception as e:
        bad = 1
        print(f"{line}: {'not an expression' if isinstance(e, SyntaxError) else e}")
sys.exit(bad)
