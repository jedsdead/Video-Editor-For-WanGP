"""Load the plugin folder as a package named "ve" (its folder name has a hyphen), without WanGP."""
import importlib.util
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if "ve" not in sys.modules:
    spec = importlib.util.spec_from_file_location("ve", os.path.join(ROOT, "__init__.py"), submodule_search_locations=[ROOT])
    module = importlib.util.module_from_spec(spec)
    sys.modules["ve"] = module
    spec.loader.exec_module(module)
