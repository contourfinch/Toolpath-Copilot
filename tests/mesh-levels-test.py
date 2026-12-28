import json
import tempfile
from pathlib import Path
from makera_planning.mesh_levels import clip_above, projected_islands, export_level_boundaries

triangle = [[0, 0, 0], [2, 0, 2], [0, 2, 2]]
assert clip_above(triangle, 3) == []
assert len(clip_above(triangle, 1)) == 4
assert abs(projected_islands([triangle], 1).area - 1.5) < 1e-9
assert abs(projected_islands([triangle, triangle], 1).area - 1.5) < 1e-9
assert projected_islands([[[0, 0, 0], [0, 0, 2], [0, 2, 2]]], 1).area == 0
with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary)
    source = root / 'model.json'
    source.write_text(json.dumps({'coordinate_space':'native_world','meshes':[]}))
    report = export_level_boundaries(source, root/'levels', [1], [0,0,10,10],
                                    stock_top_z=2, protected_regions_xy=[[2,2,4,5]])
    assert abs(report['levels'][0]['removal_footprint_area_mm2'] - 94) < 1e-9
    assert report['protected_regions_xy'] == [[2,2,4,5]]
print("Mesh level clipping, union, degenerate projection and protected-region checks passed.")
