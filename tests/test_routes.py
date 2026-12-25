"""No route of the editor's server is hidden by an earlier one with a placeholder (FastAPI matches in order)."""
import os
import re


def test_no_shadowed_routes():
    src = open(os.path.join(os.path.dirname(__file__), "..", "server.py"), encoding="utf-8").read()
    routes = re.findall(r'@app\.(get|post|delete|put)\("([^"]+)"', src)
    def rx(path):
        return re.compile("^" + re.sub(r"\{[^}:]+(:path)?\}", lambda m: "(.+)" if m.group(1) else "([^/]+)", path) + "$")
    shadowed = []
    for i, (meth, path) in enumerate(routes):
        if "{" not in path:
            continue
        r = rx(path)
        shadowed += [(path, later) for m2, later in routes[i + 1:] if m2 == meth and r.match(later.replace("{", "X").replace("}", "X"))]
    assert shadowed == []
