"""Compatibility imports for the shared guide; implementation lives in makera_planning."""
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.access import (attach_access_stock, validate_access_stock, StockGrid, cardinal_frame, step_mesh,
    project_height, line_height, region_mask, polygon_contains, cutter_floor,
    surface_mesh, rectangles, triangulate_quads, write_stl)
