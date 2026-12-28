"""Export selected horizontal STEP face wires as a new world-XY DXF; no Studio calls."""
import io
import json
import math
from pathlib import Path
import sys
from build123d import ExportDXF, GeomType, Matrix, Pos, import_step
from OCP.gp import gp_Trsf

TOLERANCE = 1e-5
WORLD_TOLERANCE = 0.001


def main():
    try:
        print(json.dumps(extract_boundaries(json.loads(sys.argv[1])), allow_nan=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)


def extract_boundaries(request):
    source, target = Path(request["source_path"]), Path(request["path"])
    if not source.is_absolute() or source.suffix.lower() not in (".step", ".stp"):
        raise ValueError("Expected an absolute STEP source path")
    if not target.is_absolute() or target.suffix.lower() != ".dxf" or target.exists():
        raise ValueError("Expected a new absolute DXF output path")
    values = request["world_matrix_column_major"]
    world_plane = "world_plane_z_mm" in request
    if world_plane == ("plane_z_mm" in request):
        raise ValueError("Choose exactly one source plane_z_mm or world_plane_z_mm")
    validate_transform(values, world_plane)
    plane_z = request["world_plane_z_mm" if world_plane else "plane_z_mm"]
    if not isinstance(plane_z, (int, float)) or not math.isfinite(plane_z):
        raise ValueError("Expected a finite plane height")
    rigid = gp_Trsf()
    rigid.SetValues(*[values[column * 4 + row] for row in range(3) for column in range(4)])
    transform = Matrix(rigid)
    model = import_step(source)
    candidates = [(i, face) for i, face in enumerate(model.faces(), 1)
                  if face.geom_type == GeomType.PLANE and horizontal_at(
                      face.transform_shape(transform) if world_plane else face,
                      plane_z, WORLD_TOLERANCE if world_plane else TOLERANCE)]
    requested = request.get("source_face_indices")
    if requested is not None:
        if not requested or len(set(requested)) != len(requested) or not set(requested) <= {i for i, _ in candidates}:
            raise ValueError("source_face_indices must be distinct source BRep indices on the requested plane, not Studio face IDs")
        candidates = [(i, face) for i, face in candidates if i in requested]
    if not candidates:
        raise ValueError("No horizontal planar faces at the requested plane height")
    exporter, faces = ExportDXF(), []
    for index, face in candidates:
        faces.append(export_face(exporter, face, index, transform))
    content = io.BytesIO()
    exporter.write(content)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as output:
        output.write(content.getvalue())
    return {
        "path": str(target), "source_path": str(source),
        "source_plane_z_mm": None if world_plane else plane_z,
        "world_plane_z_mm": plane_z if world_plane else None,
        "horizontal_tolerance_mm": WORLD_TOLERANCE,
        "world_matrix_column_major": values, "units": "mm", "coordinate_system": "Supplied matrix XY projected to DXF Z=0; active-setup matrices produce setup XY for import on that same side",
        "face_count": len(faces), "wire_count": sum(len(f["loops"]) for f in faces), "faces": faces,
        "imported": False, "geometry_source": "STEP BRep face wires; curves retained by build123d DXF exporter",
        "next": "Import once with import_file, inspect list_objects layers/bounds, then choose outer and inner loops appropriate to the pocket or contour. Add a separate outer clearing boundary when protecting raised islands.",
        "limitations": ["Source BRep indices are not Studio face IDs; verify plane height, bounds and placement.",
                        "Faces are not unioned or clipped; nested loops preserve geometry but do not choose machining semantics.",
                        "No stock, toolpath, cutter compensation or simulation is generated."]
    }


def validate_transform(values, world_plane=False):
    if len(values) != 16 or not all(math.isfinite(v) for v in values):
        raise ValueError("Expected a finite 4x4 world matrix")
    close = lambda a, b: abs(a - b) < TOLERANCE
    if any(not close(values[i], 0) for i in (3, 7, 11)) or not close(values[15], 1):
        raise ValueError("Expected an affine world matrix")
    axes = [values[i:i + 3] for i in (0, 4, 8)]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    scale2 = dot(axes[0], axes[0])
    if scale2 < 1e-12 or any(abs(dot(a, b) - (scale2 if i == j else 0)) >= scale2 * TOLERANCE
                           for i, a in enumerate(axes) for j, b in enumerate(axes)):
        raise ValueError("Only rigid or uniformly scaled transforms are supported")
    a, b, c = axes
    determinant = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    if determinant <= 0:
        raise ValueError("Reflected transforms are not supported")
    if not world_plane and any(not close(values[i], 0) for i in (2, 6, 8, 9)):
        raise ValueError("Source-Z plane must remain horizontal; use world_plane_z_mm")


def horizontal_at(face, z, tolerance=TOLERANCE):
    box = face.bounding_box()
    return face.geom_type == GeomType.PLANE and box.size.Z < tolerance and abs(box.min.Z - z) < tolerance


def export_face(exporter, face, index, transform):
    world = face.transform_shape(transform)
    box = world.bounding_box()
    if box.size.Z >= WORLD_TOLERANCE:
        raise ValueError("Transformed face is not horizontal")
    loops = [("outer", world.outer_wire()), *[("inner", wire) for wire in world.inner_wires()]]
    metadata = []
    for number, (role, wire) in enumerate(loops):
        if not wire.is_closed:
            raise ValueError("STEP face contains an open boundary")
        layer = f"FACE_{index}_{role.upper()}_{number}"
        exporter.add_shape(Pos(0, 0, -box.min.Z) * wire, layer=layer)
        bounds = wire.bounding_box()
        metadata.append({"layer": layer, "role": role, "closed": True,
                         "world_bounds_xy_mm": {"min": [bounds.min.X, bounds.min.Y], "max": [bounds.max.X, bounds.max.Y]}})
    return {"source_face_index": index, "source_bounds_mm": bounds_dict(face.bounding_box()),
            "world_bounds_mm": bounds_dict(box), "loops": metadata}


def bounds_dict(box):
    return {"min": list(box.min), "max": list(box.max)}


if __name__ == "__main__":
    main()
