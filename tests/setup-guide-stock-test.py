"""Real CAD checks for cumulative stock lineage, in an isolated temporary folder."""
import copy
from pathlib import Path
import tempfile
import unittest
import sys
from build123d import Box, Pos, Compound, export_step
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from setup_guide_stock import attach_expected_stock, check_contains


class StockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.raw = Box(20,20,20)
        # Source is twice physical scale; stock snapshots are already physical mm.
        export_step(Box(16,16,16), self.base/"source.step")
        self.a = self.raw.cut(Pos(-8,0,0)*Box(6,22,22))
        self.b = self.a.cut(Pos(8,0,0)*Box(6,22,22))
        for name,shape in [("raw",self.raw),("a",self.a),("b",self.b)]:
            export_step(shape, self.base/(name+".step"))
        self.plan = {"placement_model_file":"source.step","placement_model_scale":.5,
            "steps":[{"id":"a","operation_ids":["p1"]},{"id":"turn"},{"id":"b","operation_ids":["p2"]}],
            "expected_stock":{"units":"mm","coordinate_frame":"scaled_source","initial_step_file":"raw.step",
                "results":[{"after_step":"a","step_file":"a.step","operation_ids":["p1"],"scope":"Left margin","limitations":[]},
                           {"after_step":"b","step_file":"b.step","operation_ids":["p2"],"scope":"Right margin","limitations":[]}]}}

    def test_carries_stock_without_future_cuts_and_preserves_scale(self):
        stages = {"states":{}}
        attach_expected_stock(self.plan, stages, self.base)
        a,turn,b = self.plan["steps"]
        self.assertEqual(a["stock"],turn["stock"])
        self.assertNotEqual(turn["stock"],b["stock"])
        self.assertAlmostEqual(stages["states"][a["stock"]]["volume_mm3"],6000)
        self.assertAlmostEqual(stages["states"][b["stock"]]["volume_mm3"],4000)
        self.assertEqual(stages["states"][b["stock"]]["previous_state"],a["stock"])
        self.assertTrue(self.plan["expected_stock_validated"])

    def test_rejects_readded_material(self):
        self.plan["expected_stock"]["results"][1]["step_file"] = "raw.step"
        with self.assertRaisesRegex(ValueError,"adds material"):
            attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_rejects_target_gouge(self):
        export_step(self.a.cut(Box(2,2,22)), self.base/"gouged.step")
        self.plan["expected_stock"]["results"][0]["step_file"] = "gouged.step"
        with self.assertRaisesRegex(ValueError,"finished target"):
            attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_rejects_missing_out_of_order_or_mismatched_results(self):
        for kind in ("missing","order","ids","frame"):
            plan = copy.deepcopy(self.plan)
            if kind == "missing":plan["expected_stock"]["results"].pop()
            if kind == "order":plan["expected_stock"]["results"].reverse()
            if kind == "ids":plan["expected_stock"]["results"][0]["operation_ids"]=["stale"]
            if kind == "frame":plan["expected_stock"]["coordinate_frame"]="cam"
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                attach_expected_stock(plan,{"states":{}},self.base)

    def test_contains_disconnected_retained_waste_and_shifted_parts(self):
        pieces = Compound(children=[Pos(-7,0,0)*Box(4,4,4),Pos(7,0,0)*Box(4,4,4)])
        check_contains(self.raw,pieces,"unexpected loss")
        with self.assertRaisesRegex(ValueError,"outside"):
            check_contains(pieces,Box(2,2,2),"outside")

    def test_retained_region_is_checked_independently_of_finished_target(self):
        # A removes this waste land without gouging the small finished target.
        export_step(Pos(-8,0,0)*Box(2,4,4),self.base/"grip.step")
        self.plan["expected_stock"]["retained_regions"]=[{"id":"vise-land","step_file":"grip.step","reason":"Required grip through side setup"}]
        with self.assertRaisesRegex(ValueError,"bridge/gripping land"):
            attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_retention_can_expire_after_a_declared_step(self):
        export_step(Pos(8,0,0)*Box(2,4,4),self.base/"grip.step")
        self.plan["expected_stock"]["retained_regions"]=[{"id":"vise-land","step_file":"grip.step","reason":"Grip until transfer","through_step":"a"}]
        self.plan["expected_stock"]["require_connected_stock"]=True
        attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_disconnected_part_and_waste_fail_required_connectivity(self):
        # A finished part plus unattached waste is not a retained carrier.
        disconnected=Compound(children=[Box(8,8,8),Pos(8,0,0)*Box(2,2,2)])
        export_step(disconnected,self.base/"loose.step")
        self.plan["expected_stock"]["results"][0]["step_file"]="loose.step"
        self.plan["expected_stock"]["require_connected_stock"]=True
        with self.assertRaisesRegex(ValueError,"disconnected"):
            attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_composed_stock_preserves_base_and_retention_by_separate_lineage(self):
        export_step(Pos(-6,0,0)*Box(4,6,6),self.base/"carrier.step")
        export_step(Pos(-7,0,0)*Box(1,2,2),self.base/"land.step")
        for result in self.plan["expected_stock"]["results"]:
            result["retained_material_step_file"]="carrier.step"
        self.plan["expected_stock"]["require_connected_stock"]=True
        self.plan["expected_stock"]["retained_regions"]=[{"id":"land","step_file":"land.step","reason":"Vise land"}]
        stages={"states":{}}
        attach_expected_stock(self.plan,stages,self.base,self.base/"composed")
        self.assertAlmostEqual(stages["states"]["expected-after-b"]["volume_mm3"],4108)
        self.assertEqual(self.plan["expected_stock_validation"]["containment_proof"],"nested base and retained-material unions")
        self.assertTrue((self.base/"composed/expected-1.step").exists())
        export_step(Pos(-6.5,0,0)*Box(5,6,6),self.base/"growing.step")
        self.plan["expected_stock"]["results"][1]["retained_material_step_file"]="growing.step"
        with self.assertRaisesRegex(ValueError,"carrier adds material"):
            attach_expected_stock(self.plan,{"states":{}},self.base)

    def test_composed_carrier_must_actually_connect_to_the_part(self):
        export_step(Pos(-8,0,0)*Box(2,2,2),self.base/"loose-carrier.step")
        for result in self.plan["expected_stock"]["results"]:
            result["retained_material_step_file"]="loose-carrier.step"
        self.plan["expected_stock"]["require_connected_stock"]=True
        with self.assertRaisesRegex(ValueError,"not connected"):
            attach_expected_stock(self.plan,{"states":{}},self.base)


if __name__ == "__main__":
    unittest.main()
