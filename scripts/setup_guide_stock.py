"""Validated nominal STEP snapshots for the shared offline setup-guide renderer."""
from pathlib import Path
import math
import os


def attach_expected_stock(plan, stages, base, combined_output=None):
    """Carry the last result through handling steps; never substitute the target."""
    from build123d import import_step
    spec = plan["expected_stock"]
    if spec.get("units") != "mm" or spec.get("coordinate_frame") != "scaled_source":
        raise ValueError("expected_stock needs mm in the scaled_source coordinate frame")
    initial = read_solid(base, spec["initial_step_file"])
    target = import_step(base/plan["placement_model_file"]).scale(plan.get("placement_model_scale",1), about=(0,0,0))
    check_contains(initial, target, "Initial expected blank does not contain the target")
    current_name, current = "expected-initial", initial
    stages["states"][current_name] = stock_mesh(initial, spec["initial_step_file"])
    results = spec.get("results", [])
    step_ids = [s["id"] for s in plan["steps"]]
    ids = [r.get("after_step") for r in results]
    if len(set(ids)) != len(ids) or any(id not in step_ids for id in ids):
        raise ValueError("Expected stock results require unique existing after_step IDs")
    if ids != sorted(ids, key=step_ids.index):
        raise ValueError("Expected stock results must follow guide step order")
    by_step = {r["after_step"]:r for r in results}
    composed = any("retained_material_step_file" in r for r in results)
    if composed and not all("retained_material_step_file" in r for r in results):
        raise ValueError("Every result must declare retained material when using composed stock")
    previous_base, previous_retained = initial, initial
    retained = read_retained_regions(spec,base,step_ids)
    check_retention(initial,retained,0,spec)
    for step in plan["steps"]:
        result = by_step.get(step["id"])
        if result:
            print(f"Checking expected stock after {step['id']}", flush=True)
            operations = result.get("operation_ids")
            if not isinstance(operations,list) or not operations or not all(isinstance(s,str) and s for s in operations) or not isinstance(result.get("scope"),str) or not result["scope"] or not isinstance(result.get("limitations"), list) or not all(isinstance(s,str) for s in result["limitations"]):
                raise ValueError("Each expected result needs operation_ids, scope and explicit limitations")
            if step.get("operation_ids") != result["operation_ids"]:
                raise ValueError("Expected result operation_ids must match the machining step")
            next_base = read_solid(base, result["step_file"])
            check_contains(previous_base if composed else current, next_base, "Expected stock adds material or changes coordinate frame")
            check_contains(next_base, target, "Expected stock removes finished target material")
            stock_file = result["step_file"]
            if composed:
                auxiliary = read_solid(base,result["retained_material_step_file"])
                check_contains(previous_retained,auxiliary,"Retained carrier adds material after an earlier cut")
                check_retention(auxiliary,retained,step_ids.index(step["id"]),spec)
                next_stock = fuse_stock(next_base,auxiliary)
                if spec.get("require_connected_stock") and len(next_stock.solids()) != 1:
                    raise ValueError("Composed part and carrier are not connected")
                stock_file = write_composed_stock(next_stock,combined_output,base,len(stages["states"]))
                previous_base, previous_retained = next_base, auxiliary
            else:
                next_stock = next_base
                check_retention(next_stock,retained,step_ids.index(step["id"]),spec)
            previous = current_name
            current_name, current = "expected-after-"+step["id"], next_stock
            stages["states"][current_name] = {**stock_mesh(current,stock_file),
                "previous_state":previous,"operation_ids":result["operation_ids"],
                "scope":result["scope"],"limitations":result["limitations"]}
        elif step.get("operation_ids") or step.get("show_evidence"):
            raise ValueError("Machining steps need an expected result; use a declared unchanged STEP for unmodeled cuts")
        step["stock"] = current_name
        step["placement_only"] = False
        step["expected_scope"] = stages["states"][current_name].get("scope", "Initial raw blank")
        step["expected_limitations"] = stages["states"][current_name].get("limitations", [])
    plan["expected_stock_validated"] = True
    plan["expected_stock_validation"] = {"linear_tolerance_mm":1e-5,
        "checked_results":len(results),"retained_region_ids":[r["id"] for r in retained],
        "connected_stock_required":spec.get("require_connected_stock",False),
        "containment_proof":"nested base and retained-material unions" if composed else "nested complete stock snapshots",
        "scope":"nominal CAD containment/connectivity only; not a strength or toolpath certificate"}


def fuse_stock(base, auxiliary):
    from build123d import Compound
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
    try:
        from OCP.collections import List_TopoDS_Shape as ShapeList
    except ImportError:
        from OCP.TopTools import TopTools_ListOfShape as ShapeList
    args,tools = ShapeList(),ShapeList()
    args.Append(base.wrapped); tools.Append(auxiliary.wrapped)
    union = BRepAlgoAPI_Fuse()
    union.SetArguments(args); union.SetTools(tools); union.SetFuzzyValue(1e-5); union.Build()
    if not union.IsDone():
        raise ValueError("Cannot compose stock with retained material")
    result = Compound(union.Shape())
    if not result.is_valid or not result.solids():
        raise ValueError("Composed stock is not valid solid material")
    return result


def write_composed_stock(stock, directory, base, index):
    if directory is None:
        return None
    from build123d import export_step
    directory.mkdir(parents=True,exist_ok=True)
    path = directory/f"expected-{index}.step"
    if path.exists():
        raise ValueError("Refusing to overwrite composed stock STEP")
    export_step(stock,path)
    return Path(os.path.relpath(path,base)).as_posix()


def read_retained_regions(spec, base, step_ids):
    regions, ids = [], set()
    if type(spec.get("require_connected_stock",False)) is not bool:
        raise ValueError("require_connected_stock must be boolean")
    for row in spec.get("retained_regions",[]):
        id = row.get("id")
        if not isinstance(id,str) or not id or id in ids or not row.get("reason"):
            raise ValueError("Retained regions need unique IDs and a reason")
        through = row.get("through_step",step_ids[-1])
        if through not in step_ids:
            raise ValueError("Retained region through_step must name a guide setup step")
        regions.append({"id":id,"shape":read_solid(base,row["step_file"]),"through_index":step_ids.index(through)})
        ids.add(id)
    return regions


def check_retention(stock, regions, index, spec):
    from build123d import Compound
    if spec.get("require_connected_stock") and len(stock.solids()) != 1:
        raise ValueError("Expected stock has disconnected part/waste despite required connected retention")
    active = [r for r in regions if index <= r["through_index"]]
    if not active:
        return
    retained = Compound(children=[s for r in active for s in r["shape"].solids()])
    missing = missing_solid_volume(retained, stock.solids())
    if missing > max(1e-4, retained.volume*1e-8):
        raise ValueError(f"Expected stock cuts a required bridge/gripping land ({', '.join(r['id'] for r in active)}): {missing:.6f} mm3")


def read_solid(base, name):
    from build123d import import_step
    path = (base/name).resolve()
    if path.suffix.lower() not in (".step", ".stp"):
        raise ValueError("Expected stock snapshots must be STEP solids")
    shape = import_step(path)
    if not shape.solids() or not shape.is_valid or not math.isfinite(shape.volume) or shape.volume <= 0:
        raise ValueError("Expected stock must contain valid solid material")
    return shape


def check_contains(container, contained, message):
    # STEP round trips perturb coincident trimmed surfaces; use an explicit 10 nm
    # fuzzy tolerance, never a visual/mesh tolerance that could hide a real gouge.
    missing_volume = sum(missing_solid_volume(s, container.solids()) for s in contained.solids())
    if missing_volume > max(1e-4, contained.volume*1e-8):
        raise ValueError(f"{message}: {missing_volume:.6f} mm3")


def missing_solid_volume(solid, containers):
    from build123d import Compound
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
    try:
        from OCP.collections import List_TopoDS_Shape as ShapeList
    except ImportError:
        from OCP.TopTools import TopTools_ListOfShape as ShapeList
    args, tools = ShapeList(), ShapeList()
    args.Append(solid.wrapped)
    for shape in containers:
        tools.Append(shape.wrapped)
    cut = BRepAlgoAPI_Cut()
    cut.SetArguments(args); cut.SetTools(tools); cut.SetFuzzyValue(1e-5); cut.Build()
    if not cut.IsDone():
        raise ValueError("Expected stock containment calculation failed")
    result = Compound(cut.Shape())
    if not result.is_valid:
        raise ValueError("Expected stock containment returned invalid geometry")
    return result.volume


def stock_mesh(shape, name):
    vertices, triangles = shape.tessellate(.1)
    return {"positions":[list(v) for v in vertices],"triangles":triangles,
        "volume_mm3":shape.volume,"classification":"nominal_cad_not_simulated",
        **({"step":str(Path(name).as_posix())} if name else {})}
