"""Check linked saved setups; never certifies cumulative stock or physical fixtures."""
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", type=Path)
    parser.add_argument("sequence", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = validate(args.case.resolve(), args.sequence.resolve())
    text = json.dumps(report,indent=2)+"\n"
    if args.output:
        args.output.write_text(text,encoding="utf-8")
    print(text)


def validate(case, path):
    sequence = read(path)
    setup = read(case/"setup.json")
    features = read(case/"expected-features.json")["features"]
    source_hash = hashlib.sha256((case/"input.step").read_bytes()).hexdigest()
    if sequence.get("units") != "mm" or sequence.get("source_sha256") != source_hash:
        raise ValueError("Sequence units/source do not match the immutable part")
    expected = setup["setup_sequence"]
    actual = sequence["setups"]
    if [s["id"] for s in actual] != [s["id"] for s in expected]:
        raise ValueError("Physical setup order differs or has duplicates")
    spec = importlib.util.spec_from_file_location("guide_builder",ROOT/"scripts/build-setup-guide.py")
    module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    assigned = {}
    inspections_passed = True
    for wanted,current in zip(expected,actual):
        module.check_rigid(current["part_to_cam_column_major"])
        if max(abs(a-b) for a,b in zip(wanted["part_to_cam_column_major"],current["part_to_cam_column_major"])) > 1e-4:
            raise ValueError("Actual pose differs from the declared physical setup")
        if [current["stock_mm"][axis] for axis in ["length","width","height"]] != wanted["stock_mm"]:
            raise ValueError("Stock dimensions differ after reorientation")
        for key in ["input_state","output_state"]:
            if current[key] != wanted[key]:
                raise ValueError("Broken nominal stock-state sequence")
        project = artifact(path.parent,current["project"])
        if not project.is_file() or project.stat().st_size == 0:
            raise ValueError("Missing saved project")
        plan = read(artifact(path.parent,current["plan"]))
        native_validation = read(artifact(path.parent,current["validation"]))
        if not native_validation.get("configuration_valid"):
            raise ValueError("Local native configuration did not validate")
        check_operation_order(current,plan,native_validation)
        if "machining_mode" in wanted:
            check_native_setup(wanted,read(artifact(path.parent,current["studio_state"])))
        inspection = read(artifact(path.parent,current["inspection"]))
        completion_verified = module.inspection_completion(path.parent,current)[1]
        inspections_passed = (inspections_passed and inspection.get("verdict") == "passed"
                              and native_validation.get("task_complete") is True and completion_verified)
        owned = set(plan["recommended_sequence"])
        for coverage in current["feature_coverage"]:
            feature_id = coverage["feature_id"]
            if feature_id in assigned or not coverage.get("operation_ids") or not set(coverage["operation_ids"]) <= owned:
                raise ValueError("Duplicate, missing or foreign feature operation assignment")
            wanted_feature = next((f for f in features if f["id"] == feature_id),None)
            if wanted_feature is None or wanted_feature["setup"] != current["id"]:
                raise ValueError("Feature assigned to an inaccessible setup")
            assigned[feature_id] = coverage
    if set(assigned) != {f["id"] for f in features}:
        raise ValueError("Required feature assignment is incomplete")
    unresolved = [key for key,value in assigned.items() if value.get("status") != "covered"]
    return {"sequence_structure_valid": True, "required_features_assigned": len(assigned),
            "unresolved_feature_ids": unresolved, "geometry_complete": not unresolved and inspections_passed,
            "physical_fixture_verified": False, "cumulative_stock_verified": False,
            "scope": "Recorded source, rigid poses, saved projects, local validation and operation assignments only; no stock carryover or fixture certificate"}


def check_operation_order(current, plan, native_validation):
    actual = current["operation_ids"]
    if not actual or len(actual) != len(set(actual)):
        raise ValueError("Setup operation list is empty or duplicated")
    if actual != plan["recommended_sequence"] or actual != native_validation["actual_sequence"]:
        raise ValueError("Recorded operations differ from the planned or native validated order")


def check_native_setup(wanted, state):
    project = state["project"]
    if project["machining_mode"] != wanted["machining_mode"]:
        raise ValueError("Native machining mode differs from the physical setup")
    stock = wanted["native_stock"]
    if project["stock_shape"] != stock["shape"]:
        raise ValueError("Native stock shape differs from the declared preview envelope")
    for axis in ["length","width","height"]:
        if axis in stock and not math.isclose(project["stock_mm"][axis],stock[axis],rel_tol=0,abs_tol=1e-4):
            raise ValueError("Native stock dimensions differ from the declared preview envelope")
    if stock["shape"] == "cylindrical":
        if not math.isclose(project["stock_diameter_mm"],stock["diameter"],rel_tol=0,abs_tol=1e-4):
            raise ValueError("Native cylinder diameter differs from the declared preview envelope")


def artifact(base, value):
    path = (base/value).resolve()
    if not path.is_relative_to(base.resolve()):
        raise ValueError("Setup artifact escapes its output directory")
    return path


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
