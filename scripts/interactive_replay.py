"""Offline dashboard estimates. Never use these display meshes as CAM evidence."""
import base64
import gzip
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from makera_planning.native_stock import (COLUMN_DTYPE, StockGrid, column_volume, prepare_native_reload,
    read_snapshot, sample_columns, surface_mesh, transform_mesh, validate_snapshot_endpoint)
from makera_planning.stock_voxelization import rigid_transform


def sha(b):
    return hashlib.sha256(b).hexdigest()


def asset(folder, data):
    raw = json.dumps(data, separators=(',', ':'), allow_nan=False).encode()
    key = sha(raw)
    path = folder / (key + '.js')
    if not path.exists():
        packed = base64.b64encode(gzip.compress(raw, 3)).decode()
        path.write_text(f'window.camAsset("{key}","{packed}");\n', encoding='ascii')
    return key


def lines(folder, key):
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Missing motion')
    text = (folder / (key + '.js')).read_text('ascii')
    raw = gzip.decompress(base64.b64decode(text.split('"')[3]))
    if sha(raw) != key:
        raise ValueError('Changed display asset')
    data = json.loads(raw)
    path = np.asarray(data['segments'], dtype='<f4').reshape(-1, 6)
    if data['sampled'] or len(path) != data['total'] or not np.isfinite(path).all():
        raise ValueError('Incomplete path')
    return path


def snapshot(root, row, source):
    path = (root / row['file']).resolve()
    if not path.is_relative_to(root) or sha(path.read_bytes()) != row['hash']:
        raise ValueError('Changed snapshot')
    raw = json.loads(path.read_bytes())
    if (path.parent / raw['columns_file']).resolve().parent != path.parent:
        raise ValueError('Expected adjacent columns')
    record, columns = read_snapshot(path)
    validate_snapshot_endpoint(record, row['ids'])
    if record.get('stock_mode') == 'rotary' or record['source_sha256'] != source or record['sha256'] != row['columns'] or record.get('rotary_stock'):
        raise ValueError('Expected same-source rectangular stock')
    return record, columns


def incoming(root, data, end, frame):
    seed = end.get('seed') or {}
    meta = end['meta']
    high = end['engine_bounds_mm']['max']
    if not seed:
        src = np.zeros((meta['ny'], meta['nx']), dtype=COLUMN_DTYPE)
        src['count'] = 1
        src['segments'][:, :, 0, 1] = high[2]
        return src
    if seed.get('applied') != 1 or seed.get('error') or seed.get('readback_sha256') != seed['prepared_sha256']:
        raise ValueError('Unverified transfer')
    row = next(s for s in data['simulations'] if s['columns'] == seed['source_sha256'])
    rec, src = snapshot(root, row, data['source'])
    world = rigid_transform(end['source_to_world_column_major'])
    source_to_engine = world.copy()
    source_to_engine[:3, 3] -= np.round((world @ frame)[:3, 3], 4)
    target = dict(source_to_engine_column_major=source_to_engine.T.ravel(),
                  stock_mm=dict(zip(('length', 'width', 'height'), high)),
                  max_reorientation_gap_mm=(seed.get('reload_adjustment') or {}).get('allowed_gap_mm'))
    src, _, _ = prepare_native_reload(rec, src, target)
    if sha(src.tobytes()) != seed['prepared_sha256']:
        raise ValueError('Reoriented stock differs from loaded stock')
    return src


def group(root, data, row, prior, node, tmp):
    layout = data['setups'][row['setup']]
    end, final_stock = snapshot(root, row, data['source'])
    meta = end['meta']
    pitch, nx, ny = meta['pitch_mm'], meta['nx'], meta['ny']
    frame = rigid_transform(end['engine_to_source_column_major'])
    world = rigid_transform(end['source_to_world_column_major'])
    transform = world @ frame
    if (not np.allclose(layout['matrix'], world.T.ravel(), atol=1e-5)
            or not np.allclose(transform[:3, :3], np.eye(3), atol=1e-5)
            or np.any(end['engine_bounds_mm']['min']) or any(meta['xy_bounds'][:2])):
        raise ValueError('Unsupported stock pose')
    if prior:
        prev, src = snapshot(root, prior, data['source'])
        if (not np.allclose(frame, rigid_transform(prev['engine_to_source_column_major']), atol=1e-5)
                or prev['meta']['pitch_mm'] != pitch
                or (prev.get('seed') or {}).get('prepared_sha256') != (end.get('seed') or {}).get('prepared_sha256')):
            raise ValueError('Incompatible checkpoints')
    else:
        src = incoming(root, data, end, frame)
    if src.shape != (ny, nx):
        raise ValueError('Grid changed')
    start = len(prior['ids']) if prior else 0
    ops = layout['operations'][start:len(row['ids'])]
    folder = root / 'artifacts/views'
    tools = []
    for i, op in enumerate(ops):
        detail = layout['details'][start+i]['path']
        if op.get('sampled') or not op.get('lines') or len(detail['tools']) != 1 or detail['id'] != op['id']:
            break
        tool = detail['tools'][0]
        if tool['toolType'] not in (0, 1, 5) or not 0 < tool['diameter'] <= 100:
            break
        lines(folder, op['lines']).tofile(tmp / f'path{i}')
        tools.append([tool['diameter'], tool['toolType']])
    if not tools:
        return {}
    src.tofile(tmp / 'stock')
    # Never attribute removal to voxels still present in the recorded end state.
    idx = np.maximum(0, final_stock['count'] - 1)
    ceiling = np.take_along_axis(final_stock['segments'][:,:,:,1], idx[:,:,None], axis=2)[:,:,0]
    np.where(final_stock['count'] > 0, ceiling, np.float32(0)).tofile(tmp / 'floor')
    params = dict(nx=nx, ny=ny, pitch=pitch, offset=transform[:3, 3].tolist(), tools=tools, ops=len(ops))
    run = subprocess.run([node, Path(__file__).with_name('interactive-sweep.mjs')], input=json.dumps(params),
                         text=True, capture_output=True, check=True, cwd=tmp, timeout=100)
    series = json.loads(run.stdout)
    grid = StockGrid(np.zeros(3), end['engine_bounds_mm']['max'], max(pitch, max(end['engine_bounds_mm']['max'])/200))
    base = sample_columns(src, meta, grid)
    ix, iy = [(v/pitch).astype(int) for v in grid.centres[:2]]
    result = {}
    observed = column_volume(src, pitch) - column_volume(final_stock, pitch)
    predicted = sum(item['total'] for item in series)
    for i, item in enumerate(series):
        key = ops[i]['id']
        out = result[key] = dict(trace=asset(folder, item), estimated_mm3=item['total'], diameter=tools[i][0],
                                 shape=tools[i][1], pitch=pitch)
        if len(series) == len(ops):
            out.update(group_estimate=predicted, group_observed=observed)
        if i+1 < len(ops):
            height = np.fromfile(tmp / f'height{i}', dtype='<f4').reshape(ny, nx)[np.ix_(iy, ix)].T
            material = base & (grid.centres[2][None, None, :] < height[:, :, None])
            if material.any():
                mesh = transform_mesh(surface_mesh(material, grid.low, grid.spacing), frame.T.ravel())
                out['model'] = asset(folder, dict(positions=np.round(mesh['positions'], 5).tolist(), indices=mesh['triangles']))
    return result


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    data = json.loads((root / 'data/project.json').read_bytes())
    requests = json.load(sys.stdin)
    for request in requests:
        try:
            row = data['simulations'][request['index']]
            prior = data['simulations'][request['prior']] if request['prior'] is not None else None
            if row['hash'] != request['hash'] or (prior and prior['hash'] != request['base']):
                raise ValueError('Snapshot selection changed')
            with tempfile.TemporaryDirectory() as name:
                request['output'] = group(root, data, row, prior, sys.argv[2], Path(name))
        except Exception as exc:
            request['error'] = f'{type(exc).__name__} {exc}'[:200]
    print(json.dumps(requests, allow_nan=False))
