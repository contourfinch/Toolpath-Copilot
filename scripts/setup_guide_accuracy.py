"""Bind a standalone stock comparison to a guide's verified native checkpoints."""
import base64
import hashlib
import json
import math
from pathlib import Path
import re


METRICS = ("iou", "excess_mm3", "overcut_mm3", "surface_p95_mm", "within_tolerance", "tolerance_mm", "pitch_mm")
CHECKPOINT_KEYS = ("setup", "manifest_sha256", "columns_sha256", "simulated_path_ids", "seed_sha256")
PAYLOAD = re.compile(r'<script\s+id="payload"\s+type="application/json">(.*?)</script>', re.DOTALL)


def bind_stock_accuracy(plan, stages, base):
    """Call after native stock verification and before presentation steps are expanded."""
    spec = plan["stock_accuracy"]
    if not isinstance(spec, dict) or set(spec) != {"metrics_file", "overlay_file"}:
        raise ValueError("stock_accuracy requires metrics_file and overlay_file")
    metrics_file, overlay_file = (resolve_attachment(base, spec[key]) for key in ("metrics_file", "overlay_file"))
    result = read_json(metrics_file)
    provenance = result["provenance"]
    check_target(plan, base, provenance)
    check_setup_poses(plan, provenance, metrics_file)
    check_chain(plan["steps"], stages, provenance, result["metrics"])
    scope_file = find_provenance_file(metrics_file, provenance["scope_path"], provenance["scope_sha256"])
    if read_json(scope_file) != result["scope"]:
        raise ValueError("Accuracy scope differs from its verified scope file")
    for item in result["scope"].get("exclude_step_files", []):
        if file_digest(scope_file.parent / item["path"]) != item["sha256"]:
            raise ValueError("Accuracy exclusion STEP changed")
    overlay = overlay_file.read_bytes()
    if hashlib.sha256(overlay).hexdigest() != result["binding"]["overlay_sha256"]:
        raise ValueError("Accuracy overlay hash differs from the measured artifact")
    check_overlay(overlay, result["metrics"], result["scope"])
    return {"html_base64": base64.b64encode(overlay).decode("ascii"),
            "overlay_sha256": result["binding"]["overlay_sha256"], "metrics_sha256": file_digest(metrics_file)}


def resolve_attachment(base, name):
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Accuracy attachment requires a nonempty file path")
    path = (base / name).resolve()
    if not path.is_file():
        raise ValueError(f"Missing stock accuracy attachment: {name}")
    return path


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_target(plan, base, provenance):
    if plan.get("units") != "mm" or provenance["step_sha256"] != plan["source_sha256"]:
        raise ValueError("Accuracy source identity or units differ from guide")
    if file_digest(base / plan["placement_model_file"]) != provenance["step_sha256"]:
        raise ValueError("Accuracy source STEP bytes differ from guide")
    if plan.get("placement_model_scale", 1) != provenance["model_scale"]:
        raise ValueError("Accuracy model scale differs from guide")


def check_setup_poses(plan, provenance, metrics_file):
    pose_fields = ("id", "part_to_cam_column_major", "part_to_fixture_column_major")

    def poses(steps):
        return [{key: step.get(key) for key in pose_fields} for step in steps]

    original = provenance.get("guide_setups")
    if original is None:
        # Older comparisons retain the original input guide's byte hash instead.
        source = find_provenance_file(metrics_file, provenance["guide_plan_path"], provenance["guide_plan_sha256"])
        original = read_json(source)["steps"]
    if poses(plan["steps"]) != poses(original):
        raise ValueError("Accuracy physical setup poses differ from guide")


def find_provenance_file(metrics_file, filename, digest):
    path = Path(filename)
    # A portable report can reference an exact run-root-relative path, while a
    # directly generated comparison supplies absolute source and scope paths.
    candidates = [path] if path.is_absolute() else [root / path for root in metrics_file.parents]
    for candidate in candidates:
        if candidate.is_file() and file_digest(candidate) == digest:
            return candidate
    raise ValueError(f"Accuracy provenance file missing or changed: {filename}")


def check_chain(steps, stages, provenance, metrics):
    if stages.get("representation") != "native_simulation_stock":
        raise ValueError("Accuracy needs completed cumulative native guide stock")
    verified = [dict(checkpoint, setup=setup["setup"])
                for setup in stages["native_stock_audit"] for checkpoint in setup["checkpoints"]]
    plan_operations = [(step["id"], operation) for step in steps for operation in step["operation_ids"]]
    native_operations = [(c["setup"], operation) for c in verified for operation in c["simulated_path_ids"]]
    if plan_operations != native_operations:
        raise ValueError("Accuracy operations differ from the physical guide steps")
    combination = stages.get("stage_combination")
    measured_combination = provenance.get("stage_combination")
    if (combination or measured_combination) and (not combination or not measured_combination or any(
            combination[key] != measured_combination.get(key) for key in ("kind", "blank_stage"))):
        raise ValueError("Accuracy stage combination differs from the guide stock")
    measured = provenance["chain"]
    if not verified or len(measured) != len(verified):
        raise ValueError("Accuracy cumulative checkpoint count differs from guide")
    for a, b in zip(verified, measured):
        if any(a[key] != b[key] for key in CHECKPOINT_KEYS):
            raise ValueError("Accuracy cumulative setup, ordered operations or stock checkpoint differs from guide")
    last = verified[-1]
    if last["manifest_sha256"] != provenance["final_snapshot_sha256"] or last["columns_sha256"] != provenance["final_columns_sha256"]:
        raise ValueError("Accuracy final stock differs from the completed guide snapshot")
    source = stages["states"]["native-after-" + last["setup"]]["native_source"]
    if not math.isclose(metrics["pitch_mm"], source["native_pitch_mm"], rel_tol=1e-7, abs_tol=0):
        raise ValueError("Accuracy reporting pitch differs from native stock grid")


def check_overlay(overlay, metrics, scope):
    html = overlay.decode("utf-8-sig")
    if not re.match(r'\s*<!doctype html>\s*<html(?: lang="[\w-]+")?>\s*<head\s*>', html, re.IGNORECASE):
        raise ValueError("Accuracy overlay requires the offline viewer document header")
    match = PAYLOAD.search(html)
    if not match:
        raise ValueError("Accuracy overlay is missing its embedded geometry payload")
    payload = json.loads(match[1])
    target = payload.get("layers", {}).get("target", {})
    if not isinstance(target.get("count"), int) or target["count"] <= 0 or not target.get("xyz"):
        raise ValueError("Accuracy overlay is missing target geometry")
    extra = ("scoped_iou","finished_part_iou","finished_part_excess_mm3","scoped_waste_mm3","part_outside_scope_mm3")
    for key in ("finished_part_basis","release_status"):
        if metrics.get(key) != payload["metrics"].get(key):
            raise ValueError(f"Accuracy overlay metric differs from report: {key}")
    for key in METRICS + tuple(k for k in extra if k in metrics or payload["metrics"].get(k) is not None):
        x = metrics[key]
        if x is not None and (type(x) not in (int, float) or not math.isfinite(x) or x < 0):
            raise ValueError(f"Invalid accuracy metric: {key}")
        if key in ("iou", "scoped_iou", "finished_part_iou", "within_tolerance") and x is not None and x > 1:
            raise ValueError(f"Invalid accuracy fraction: {key}")
        if payload["metrics"][key] != x:
            raise ValueError(f"Accuracy overlay metric differs from report: {key}")
    if payload["scope"]["label"] != scope["label"] or payload["scope"].get("excluded", []) != scope.get("excluded", []):
        raise ValueError("Accuracy overlay shows a different scope")
