"""Reject mixed-mode setup records that hide wrong stock or stale operations."""
import copy
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("sequence",ROOT/"scripts/validate-setup-sequence.py")
sequence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sequence)


class SetupSequenceTests(unittest.TestCase):
    def setUp(self):
        self.wanted = {"machining_mode":"rotary", "native_stock":{
            "shape":"cylindrical","length":80,"diameter":36}}
        self.state = {"project":{"machining_mode":"rotary","stock_shape":"cylindrical",
            "stock_mm":{"length":80,"width":36,"height":36},"stock_diameter_mm":36}}

    def test_accepts_declared_cylindrical_setup(self):
        sequence.check_native_setup(self.wanted,self.state)

    def test_rejects_wrong_mode_shape_length_or_diameter(self):
        for field,value in [("machining_mode","three_axis"),("stock_shape","rectangular"),
                            ("stock_diameter_mm",1),("stock_diameter_mm",float("nan"))]:
            state = copy.deepcopy(self.state)
            state["project"][field] = value
            with self.assertRaises(ValueError):
                sequence.check_native_setup(self.wanted,state)
        self.state["project"]["stock_mm"]["length"] = 300
        with self.assertRaises(ValueError):
            sequence.check_native_setup(self.wanted,self.state)

    def test_checks_all_rectangular_axes(self):
        wanted = {"machining_mode":"three_axis","native_stock":{
            "shape":"rectangular","length":36,"width":36,"height":80}}
        state = {"project":{"machining_mode":"three_axis","stock_shape":"rectangular",
            "stock_mm":{"length":36,"width":36,"height":80}}}
        sequence.check_native_setup(wanted,state)
        for axis in ["length","width","height"]:
            bad = copy.deepcopy(state)
            bad["project"]["stock_mm"][axis] += 1
            with self.assertRaises(ValueError):
                sequence.check_native_setup(wanted,bad)

    def test_rejects_reordered_stale_missing_or_duplicate_operations(self):
        current = {"operation_ids":["rough","finish"]}
        plan = {"recommended_sequence":["rough","finish"]}
        native = {"actual_sequence":["rough","finish"]}
        sequence.check_operation_order(current,plan,native)
        for operations in [["finish","rough"],["old"],[],["rough","rough"]]:
            with self.assertRaises(ValueError):
                sequence.check_operation_order({"operation_ids":operations},plan,native)
        with self.assertRaises(ValueError):
            sequence.check_operation_order(current,plan,{"actual_sequence":["old"]})


if __name__ == "__main__":
    unittest.main()
