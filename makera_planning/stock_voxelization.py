"""Rasterize closed STEP solids on the centre lattice of native stock columns."""
from dataclasses import dataclass
import hashlib
import math
import numpy as np


MAX_VOXELS = 1_000_000_000


@dataclass
class Lattice:
    low: np.ndarray
    pitch: float
    shape: tuple

    @classmethod
    def from_snapshot(cls, record, max_voxels=None):
        bounds = record['engine_bounds_mm']
        low, high = map(lambda x: np.asarray(x, dtype=float), (bounds['min'], bounds['max']))
        meta = record['meta']
        pitch = float(meta['pitch_mm'])
        shape = (meta['nx'], meta['ny'], round((high[2]-low[2])/pitch))
        if min(shape) < 1 or math.prod(shape) > (MAX_VOXELS if max_voxels is None else max_voxels):
            raise ValueError('Native voxel dimensions exceed supported range')
        if not np.allclose(np.array(shape)*pitch, high-low, atol=1e-4, rtol=0):
            raise ValueError('Native frame has partial boundary cells; comparison unavailable')
        return cls(low, pitch, shape)

    def centres(self, axis):
        return self.low[axis] + (np.arange(self.shape[axis]) + .5)*self.pitch


def rigid_transform(values):
    a = np.asarray(values, dtype=float)
    if a.size != 16 or not np.isfinite(a).all():
        raise ValueError('Missing finite native rigid transform')
    a = a.reshape(4, 4).T
    if (not np.allclose(a[3], [0, 0, 0, 1], atol=1e-6, rtol=0)
            or not np.allclose(a[:3, :3].T @ a[:3, :3], np.eye(3), atol=1e-6, rtol=0)
            or abs(np.linalg.det(a[:3, :3])-1) > 1e-6):
        raise ValueError('Native frame is scaled, sheared or reflected')
    return a


def transform_points(points, transform):
    return np.asarray(points) @ transform[:3, :3].T + transform[:3, 3]


def load_step_meshes(path, expected_hash, scale=1, deflection=.015, angle=.1):
    from build123d import import_step
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.BRep import BRep_Tool
    from OCP.TopLoc import TopLoc_Location
    from OCP.TopAbs import TopAbs_REVERSED
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected_hash.lower():
        raise ValueError('STEP hash differs from the declared model')
    if not all(math.isfinite(n) and n > 0 for n in (scale, deflection, angle)):
        raise ValueError('Invalid model scale or meshing tolerance')
    meshes = []
    for solid in import_step(path).solids():
        if scale != 1:
            solid = solid.scale(scale, about=(0, 0, 0))
        if not solid.is_valid or solid.volume <= 0:
            raise ValueError('Target contains an invalid or empty solid')
        mesher = BRepMesh_IncrementalMesh(solid.wrapped, deflection, False, angle, True)
        if not mesher.IsDone():
            raise ValueError('OpenCASCADE could not tessellate STEP solid')
        vertices, triangles = [], []
        for face in solid.faces():
            location = TopLoc_Location()
            mesh = BRep_Tool.Triangulation_s(face.wrapped, location)
            if mesh is None:
                raise ValueError('STEP face has no triangulation')
            offset = len(vertices)
            vertices.extend(mesh.Node(i).Transformed(location.Transformation()).Coord()
                            for i in range(1, mesh.NbNodes()+1))
            for i in range(1, mesh.NbTriangles()+1):
                a, b, c = mesh.Triangle(i).Get()
                if face.wrapped.Orientation() == TopAbs_REVERSED:
                    b, c = c, b
                triangles.append((offset+a-1, offset+b-1, offset+c-1))
        meshes.append((np.asarray(vertices), np.asarray(triangles), float(solid.volume)))
    if not meshes:
        raise ValueError('STEP contains no closed solid')
    return meshes


def voxelize_solids(meshes, grid, engine_to_source, *, require_containment=True):
    inverse = np.linalg.inv(engine_to_source)
    material = np.zeros(grid.shape, dtype=bool)
    for vertices, indices, _ in meshes:
        points = transform_points(vertices, inverse)
        if require_containment and ((points.min(axis=0) < grid.low-1e-4).any()
                or (points.max(axis=0) > grid.low + np.array(grid.shape)*grid.pitch + 1e-4).any()):
            raise ValueError('Target extends outside native stock coverage')
        material |= rasterize_solid(points, indices, grid)
    return material


def rasterize_solid(vertices, indices, grid):
    # One parity flip at each crossing of a vertical ray and a triangle.
    # A half-open top-left edge rule gives shared diagonals exactly one owner.
    # A terminal plane keeps both below-grid and above-grid crossings auditable.
    nx, ny, nz = grid.shape
    crossings = np.zeros((nx, ny, nz+1), dtype=np.uint8)
    p = (vertices-grid.low)/grid.pitch - .5
    for corners in indices:
        a, b, c = p[corners]
        area = cross(b-a, c-a)
        if abs(area) < 1e-12:
            continue
        if area < 0:
            b, c = c, b
            area = -area
        lo = np.maximum(0, np.ceil(np.minimum(np.minimum(a[:2], b[:2]), c[:2])).astype(int))
        hi = np.minimum([nx-1, ny-1], np.floor(np.maximum(np.maximum(a[:2], b[:2]), c[:2])).astype(int))
        if (hi < lo).any():
            continue
        xs, ys = np.ogrid[lo[0]:hi[0]+1, lo[1]:hi[1]+1]
        def edge(v, w):
            # Use canonical endpoint order so opposite directions produce exact negatives.
            if (v[0], v[1]) > (w[0], w[1]):
                return -((v[0]-w[0])*(ys-w[1]) - (v[1]-w[1])*(xs-w[0]))
            return (w[0]-v[0])*(ys-v[1]) - (w[1]-v[1])*(xs-v[0])
        wa, wb, wc = edge(b, c), edge(c, a), edge(a, b)
        valid = edge_inside(wa, b, c) & edge_inside(wb, c, a) & edge_inside(wc, a, b)
        x, y = np.nonzero(valid)
        if len(x):
            z = (wa[x, y]*a[2] + wb[x, y]*b[2] + wc[x, y]*c[2])/area
            k = np.clip(np.ceil(z).astype(int), 0, nz)
            crossings[x+lo[0], y+lo[1], k] ^= 1
    np.bitwise_xor.accumulate(crossings, axis=2, out=crossings)
    if np.any(crossings[:, :, -1]):
        raise ValueError('Unpaired STEP crossings on the native column lattice')
    return crossings[:, :, :-1].view(bool)


def cross(a, b):
    return a[0]*b[1]-a[1]*b[0]


def edge_inside(value, start, end):
    inclusive = end[1] > start[1] or (end[1] == start[1] and end[0] < start[0])
    return value >= 0 if inclusive else value > 0


def native_material(columns, grid):
    material = np.zeros(grid.shape, dtype=bool)
    heights = grid.centres(2)[None, None, :]
    for begin in range(0, grid.shape[0], 12):
        stripe = columns[:, begin:begin+12].T
        block = material[begin:begin+12]
        for k in range(int(stripe['count'].max())):
            pair = stripe['segments'][:, :, k]
            block |= ((stripe['count'][:, :, None] > k)
                      & (heights >= pair[:, :, 0, None]) & (heights < pair[:, :, 1, None]))
    return material


def sample_native_material(columns, record, grid, grid_to_source, slab=8):
    """Material of another native result at this lattice's cell centres (nearest column)."""
    from .native_stock import sample_native_points
    material = np.zeros(grid.shape, dtype=bool)
    ys, zs = grid.centres(1), grid.centres(2)
    for begin in range(0, grid.shape[0], slab):
        xs = grid.centres(0)[begin:begin+slab]
        points = np.stack(np.meshgrid(xs, ys, zs, indexing='ij'), axis=-1)
        source = transform_points(points.reshape(-1, 3), grid_to_source)
        material[begin:begin+slab] = sample_native_points(columns, record, source).reshape(points.shape[:3])
    return material


def native_voxel_count(columns, grid):
    """Count lattice cells native_material would fill, without allocating the 3D mask."""
    heights = grid.centres(2)
    total = 0
    for k in range(int(columns['count'].max(initial=0))):
        active = columns['count'] > k
        pair = columns['segments'][:, :, k][active].astype(np.float64)
        total += int((np.searchsorted(heights, pair[:, 1], 'left') - np.searchsorted(heights, pair[:, 0], 'left')).sum())
    return total


def roi_crop(grid, engine_to_source, roi, margin_cells=2):
    """Engine-axis index window enclosing a source-frame ROI box with a margin of excluded cells."""
    low, high = (np.asarray(roi[key], dtype=float) for key in ('min', 'max'))
    corners = np.array([[x, y, z] for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])])
    engine = transform_points(corners, np.linalg.inv(engine_to_source))
    start = np.floor((engine.min(axis=0)-grid.low)/grid.pitch).astype(int) - margin_cells
    stop = np.ceil((engine.max(axis=0)-grid.low)/grid.pitch).astype(int) + margin_cells
    start, stop = np.maximum(start, 0), np.minimum(stop, grid.shape)
    if np.any(stop <= start):
        raise ValueError('Evaluation ROI lies outside the native stock lattice')
    return start, stop


def box_mask(grid, engine_to_source, bounds):
    low, high = (np.asarray(bounds[key], dtype=float) for key in ('min','max'))
    if low.shape != (3,) or high.shape != (3,) or not np.isfinite([low,high]).all() or np.any(low >= high):
        raise ValueError('Invalid source-frame box')
    mask = np.empty(grid.shape, dtype=bool)
    x, y, z = [grid.centres(i) for i in range(3)]
    for begin in range(0, len(x), 12):
        block = mask[begin:begin+12]
        block.fill(True)
        for axis in range(3):
            a, b, c, d = engine_to_source[axis]
            coords = a*x[begin:begin+12,None,None] + b*y[None,:,None] + c*z[None,None,:] + d
            block &= (coords >= low[axis]) & (coords <= high[axis])
    return mask
