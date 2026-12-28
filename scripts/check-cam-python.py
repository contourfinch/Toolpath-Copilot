"""Test the same interpreter used by the CAM helpers. Exit 2 permits a local repair."""
import sys
import importlib
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path


def main():
    if sys.version_info < (3, 11):
        sys.exit("CAM requires Python 3.11 or newer.")
    import tomllib
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    try:
        from packaging.requirements import Requirement
    except ImportError:
        print("Missing packaging", file=sys.stderr)
        return 2
    requirements = tomllib.loads((root / "pyproject.toml").read_text("utf8"))["project"]["dependencies"]
    requirements += (root / "requirements-models.txt").read_text("utf8").splitlines()
    problems = []
    for line in requirements:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        requirement = Requirement(line)
        try:
            actual = version(requirement.name)
            if actual not in requirement.specifier:
                problems.append(f"{line} required, found {actual}")
        except PackageNotFoundError:
            problems.append(f"Missing {line}")
    if problems:
        print(", ".join(problems), file=sys.stderr)
        return 2
    for name in ("numpy", "scipy", "build123d", "OCP", "PIL.Image", "shapely", "ezdxf",
                 "matplotlib", "makera_planning"):
        try:
            importlib.import_module(name)
        except (ImportError, OSError) as exc:
            print(f"Cannot import {name}: {exc}", file=sys.stderr)
            return 2
    print(f"Python {sys.version.split()[0]}, NumPy {version('numpy')} and CAM libraries")
    return 0


if __name__ == "__main__":
    sys.exit(main())
