import base64
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from setup_guide_accuracy import bind_stock_accuracy


class AccuracyGuideTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.comparison = self.base / "comparison"
        self.comparison.mkdir()
        (self.base / "part.step").write_bytes(b"fixture source bytes")
        sha = lambda data: hashlib.sha256(data).hexdigest()
        source = sha(b"fixture source bytes")
        pose = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
        steps = [{"id": name, "part_to_cam_column_major": pose[:], "part_to_fixture_column_major": pose[:],
                  "operation_ids": ids} for name, ids in [("top", ["rough", "finish"]), ("bottom", ["bore"])]]
        self.plan = {"units": "mm", "source_sha256": source, "placement_model_file": "part.step", "steps": steps,
                     "stock_accuracy": {"metrics_file": "comparison/metrics.json", "overlay_file": "comparison/overlay.html"}}
        scope = {"label": "CAD bounds", "excluded": ["Tab"]}
        scope_bytes = json.dumps(scope).encode()
        (self.comparison / "scope.json").write_bytes(scope_bytes)
        checkpoints = [{"setup": setup, "manifest_sha256": sha(f"manifest{i}".encode()), "columns_sha256": sha(f"columns{i}".encode()),
                        "seed_sha256": sha(f"columns{i-1}".encode()) if i else None, "simulated_path_ids": [op]}
                       for i, (setup, op) in enumerate([("top", "rough"), ("top", "finish"), ("bottom", "bore")])]
        self.stages = {"representation": "native_simulation_stock", "native_stock_audit": [
            {"setup": step, "checkpoints": [dict(row) for row in checkpoints if row["setup"] == step]}
            for step in ("top", "bottom")], "states": {"native-after-bottom": {"native_source": {"native_pitch_mm": .1}}}}
        metrics = {"iou": .9, "excess_mm3": 3, "overcut_mm3": 2, "surface_p95_mm": .15, "within_tolerance": .92,
                   "tolerance_mm": .2, "pitch_mm": .1}
        self.html = '<!doctype html><html><head></head><body><script id="payload" type="application/json">' + json.dumps(
            {"metrics": metrics, "scope": scope, "layers": {
                "target": {"kind": "points", "count": 1, "xyz": "AAAAAAAAAAAAAAAA", "size_mm": .1}
            }}) + '</script></body></html>'
        (self.comparison / "overlay.html").write_text(self.html, encoding="utf-8")
        self.result = {"metrics": metrics, "scope": scope, "binding": {"overlay_sha256": sha((self.comparison / "overlay.html").read_bytes())},
                       "provenance": {"step_sha256": source, "scope_path": "comparison/scope.json", "scope_sha256": sha(scope_bytes),
                                      "guide_setups": copy.deepcopy(steps), "model_scale": 1, "chain": checkpoints,
                                      "final_snapshot_sha256": checkpoints[-1]["manifest_sha256"],
                                      "final_columns_sha256": checkpoints[-1]["columns_sha256"]}}

    def bind(self):
        (self.comparison / "metrics.json").write_text(json.dumps(self.result), encoding="utf-8")
        return bind_stock_accuracy(self.plan, self.stages, self.base)

    def test_self_contained_and_presentation_changes(self):
        self.plan["title"] = "Presentation revision"
        data = self.bind()
        self.assertEqual(base64.b64decode(data["html_base64"]), (self.comparison / "overlay.html").read_bytes())
        self.assertNotIn(str(self.base), json.dumps(data))

    def test_original_frozen_guide_compatibility(self):
        provenance = self.result["provenance"]
        del provenance["guide_setups"]
        old = copy.deepcopy(self.plan); del old["stock_accuracy"]
        original = self.base / "original-guide-plan.json"
        original.write_bytes(json.dumps(old).encode())
        provenance.update(guide_plan_path=str(original), guide_plan_sha256=hashlib.sha256(original.read_bytes()).hexdigest())
        self.bind()
        original.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "provenance file"):
            self.bind()

    def test_reject_earlier_or_other_checkpoint(self):
        for key in ["manifest_sha256", "columns_sha256", "simulated_path_ids", "setup", "seed_sha256"]:
            with self.subTest(key=key):
                row = self.result["provenance"]["chain"][0]; old = row[key]; row[key] = "stale"
                with self.assertRaisesRegex(ValueError, "checkpoint"):
                    self.bind()
                row[key] = old

    def test_reject_final_identity_pose_and_scale_changes(self):
        for key in ["final_snapshot_sha256", "final_columns_sha256", "model_scale", "step_sha256"]:
            with self.subTest(key=key):
                p = self.result["provenance"]; old = p[key]; p[key] = "stale"
                with self.assertRaises(ValueError):
                    self.bind()
                p[key] = old
        self.plan["steps"][1]["part_to_cam_column_major"][12] = 4
        with self.assertRaisesRegex(ValueError, "poses"):
            self.bind()

    def test_reject_modified_scope_or_overlay(self):
        self.result["scope"]["label"] = "Changed ROI"
        with self.assertRaisesRegex(ValueError, "scope differs"):
            self.bind()
        self.result["scope"]["label"] = "CAD bounds"
        self.result["metrics"]["iou"] = .8
        with self.assertRaisesRegex(ValueError, "metric differs"):
            self.bind()
        self.result["metrics"]["iou"] = .9
        (self.comparison / "overlay.html").write_bytes(b"unrelated file")
        with self.assertRaisesRegex(ValueError, "overlay hash"):
            self.bind()


if __name__ == "__main__":
    unittest.main()
