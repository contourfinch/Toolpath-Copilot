"""Build display geometry only. The original snapshots remain the measurement source."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile
import numpy as np
from makera_planning.native_stock import (read_snapshot, validate_snapshot_endpoint, StockGrid,
    sample_columns, surface_mesh, transform_mesh, column_volume)
from makera_planning.stock_voxelization import rigid_transform


def main():
    mode, raw, expected = sys.argv[1:]
    path = Path(raw)
    result = {'model': model, 'stock': stock, 'analysis': analysis, 'origins': saved_origins}[mode](path, expected)
    print(json.dumps(result, allow_nan=False, separators=(',', ':')))


def saved_origins(root, expected):
    """Read setup datums from hash-matched project mirrors predating live capture."""
    state = json.loads((root / 'data/project.json').read_bytes())
    if state['source'] != expected:
        raise ValueError('Different source STEP')
    result = {}
    for key, layout in state['setups'].items():
        if layout.get('origin_mode') is not None or not layout.get('file') or layout.get('dirty'):
            continue
        path = (root / layout['file']).resolve()
        if not path.is_relative_to(root.resolve()) or path.suffix.lower() != '.mks':
            continue
        try:
            if hashlib.sha256(path.read_bytes()).hexdigest() != layout.get('sha256'):
                continue
            with zipfile.ZipFile(path) as archive:
                if archive.getinfo('makera.prj').file_size > 32*1024*1024:
                    continue
                project = json.loads(archive.read('makera.prj'))['project']
            coord = project['lstCoordinate']['0']
            if (project['emOriginPoint'] == coord['originPoint']
                    and project['stStockInfo']['StockShape'] == 1
                    and all(project['stStockInfo'][axis] == value for axis, value in layout['stock'].items())):
                result[key] = project['emOriginPoint']
        except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile):
            continue
    return result


def model(path, expected):
    from build123d import import_step
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError('Input STEP changed')
    shape = import_step(path)
    positions, indices, faces = [], [], []
    for i, face in enumerate(shape.faces(), 1):
        vertices, triangles = face.tessellate(.035, .15)
        start = len(positions)
        positions.extend([list(v) for v in vertices])
        indices.extend([[a+start, b+start, c+start] for a, b, c in triangles])
        faces.append({'id': i, 'end': len(indices), 'type': face.geom_type.name})
    xyz = np.asarray(positions)
    return dict(positions=xyz.round(5).tolist(), indices=indices, faces=faces,
                bounds=[xyz.min(0).tolist(), xyz.max(0).tolist()])


def stock(path, expected):
    raw = json.loads(path.read_bytes())
    if Path(raw['columns_file']).name != raw['columns_file'] or (
            path.parent/raw['columns_file']).resolve().parent != path.parent.resolve():
        raise ValueError('Expected adjacent column file')
    record, columns = read_snapshot(path)
    if record['source_sha256'] != expected:
        raise ValueError('Stock is for a different source')
    ids = record['completion']['path_ids']
    validate_snapshot_endpoint(record, ids)
    frame = record['engine_to_source_column_major']
    rigid_transform(frame)
    low, high = map(np.array, (record['engine_bounds_mm']['min'], record['engine_bounds_mm']['max']))
    pitch = record['meta']['pitch_mm']
    grid = StockGrid(low, high, max(pitch, max(high-low)/200))
    material = sample_columns(columns, record['meta'], grid)
    if not material.any():
        raise ValueError('No material at display resolution')
    mesh = transform_mesh(surface_mesh(material, grid.low, grid.spacing), frame)
    return dict(positions=np.round(mesh['positions'], 5).tolist(), indices=mesh['triangles'],
                ids=ids, display_pitch=float(max(grid.spacing)), pitch=pitch,
                volume=column_volume(columns, pitch), columns=record['sha256'])


def analysis(path, expected):
    record = json.loads(path.read_bytes())
    provenance = record['provenance']
    if provenance['step_sha256'] != expected or provenance.get('model_scale', 1) != 1:
        raise ValueError('Analysis needs the same unscaled source')
    overlay = path.with_name('overlay-input.json').read_bytes()
    if hashlib.sha256(overlay).hexdigest() != record['binding']['overlay_input_sha256']:
        raise ValueError('Overlay binding mismatch')
    layers = json.loads(overlay)['layers']
    points = {k: v['positions'] for k, v in layers.items() if k in ('excess', 'overcut')}
    findings = []
    clusters = path.with_name('clusters.json')
    if clusters.exists():
        review = json.loads(clusters.read_bytes())
        samples = path.with_name('cluster-samples.npz')
        if (review['provenance']['final_snapshot_sha256'] != provenance['final_snapshot_sha256']
                or review['provenance']['step_sha256'] != expected
                or hashlib.sha256(samples.read_bytes()).hexdigest() != review['samples_sha256']):
            raise ValueError('Cluster binding mismatch')
        with np.load(samples, allow_pickle=False) as archive:
            for row in review['findings']:
                item = {k: row.get(k) for k in ('id', 'kind', 'priority', 'focus_mm', 'volume_mm3')}
                item['points'] = archive[row['id']].round(4).tolist() if row['id'] in archive else []
                findings.append(item)
    return dict(points=points, findings=findings, columns=provenance['final_columns_sha256'])


if __name__ == '__main__':
    main()
