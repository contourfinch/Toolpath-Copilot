"""Conservative XY islands above horizontal levels from a native model snapshot.

This is geometry planning, not remaining-stock simulation or cutter compensation.
"""
import json
from pathlib import Path

import ezdxf
from shapely.geometry import Polygon, box
from shapely.ops import unary_union


def export_level_boundaries(snapshot_file, output_directory, levels_z, stock_xy,
                            dxf_offset_xy=(0, 0), stock_top_z=15, protected_regions_xy=()):
    snapshot = json.loads(Path(snapshot_file).read_text())
    if snapshot.get("coordinate_space") != "native_world":
        raise ValueError("Expected a native-world model snapshot")
    output = Path(output_directory)
    output.mkdir(parents=True, exist_ok=False)
    triangles = list(model_triangles(snapshot))
    blank = box(*stock_xy)
    records = []
    start_depth = 0
    for index, z in enumerate(levels_z, 1):
        depth = stock_top_z - z
        if depth <= start_depth:
            raise ValueError("Levels must descend strictly below the stock top")
        islands = unary_union([projected_islands(triangles, z + 0.0001),
                               *(box(*region) for region in protected_regions_xy)]).intersection(blank)
        removal = blank.difference(islands)
        path = output / f"level-{index:02d}.dxf"
        write_pocket_dxf(path, removal, dxf_offset_xy)
        records.append({"path": str(path.resolve()), "target_world_z_mm": z,
                        "start_depth_mm": start_depth, "end_depth_mm": depth,
                        "removal_footprint_area_mm2": removal.area,
                        "island_area_mm2": islands.area})
        start_depth = depth
    report = {"source": str(Path(snapshot_file).resolve()), "levels": records,
              "protected_regions_xy": list(protected_regions_xy),
              "basis": "Union of indexed model triangles clipped above each level; conservative XY projection",
              "limitations": ["Tessellation, not exact BRep or in-process stock.",
                              "No cutter compensation, tool access, load or simulated coverage proof."]}
    (output / "levels.json").write_text(json.dumps(report, indent=2))
    return report


def model_triangles(snapshot):
    for mesh in snapshot["meshes"]:
        positions, indices = mesh["positions"], mesh["indices"]
        for offset in range(0, len(indices), 3):
            yield [positions[index * 3:index * 3 + 3]
                   for index in indices[offset:offset + 3]]


def projected_islands(triangles, z):
    polygons = []
    for triangle in triangles:
        clipped = clip_above(triangle, z)
        if len(clipped) < 3:
            continue
        polygon = Polygon([(point[0], point[1]) for point in clipped])
        if polygon.area > 1e-10:
            polygons.append(polygon)
    return unary_union(polygons).buffer(0)


def clip_above(points, z):
    result = []
    for previous, current in zip(points[-1:] + points[:-1], points):
        a, b = previous[2] >= z, current[2] >= z
        if a != b:
            fraction = (z - previous[2]) / (current[2] - previous[2])
            result.append([previous[i] + fraction * (current[i] - previous[i])
                           for i in range(3)])
        if b:
            result.append(current)
    return result


def write_pocket_dxf(path, geometry, offset):
    doc = ezdxf.new("R2010")
    doc.units = 4
    space = doc.modelspace()
    polygons = [geometry] if geometry.geom_type == "Polygon" else list(geometry.geoms)
    for polygon in polygons:
        for ring in [polygon.exterior, *polygon.interiors]:
            points = [(x + offset[0], y + offset[1]) for x, y in
                      list(ring.simplify(0.00001).coords)[:-1]]
            space.add_lwpolyline(points, close=True)
    doc.saveas(path)
