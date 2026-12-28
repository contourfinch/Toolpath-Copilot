"""Paired, registered native stock endpoints for evaluating a CAM change."""
import json
from pathlib import Path
import numpy as np
from .native_stock import read_snapshot, validate_snapshot_step, sample_native_points
from .stock_accuracy import (file_hash, validate_captured_frame, rigid_transform, load_step_meshes,
                             comparison_lattice, native_material, scope_exclusions, voxelize_solids,
                             verify_roi_contains_meshes)
from .stock_checks import assess_stock, part_metrics, passage_checks, through_axes
from .stock_clusters import distances, evenly
from .stock_voxelization import transform_points, roi_crop


def compare_trials(request):
    step = Path(request['source_step_path'])
    digest = file_hash(step)
    scale = request.get('model_scale', 1)
    scope_file = Path(request['scope_path']) if request.get('scope_path') else None
    scope = json.loads(scope_file.read_text('utf-8-sig')) if scope_file else {}
    first = endpoint(Path(request['baseline_path']), digest, scope)
    second = endpoint(Path(request['candidate_path']), digest, scope)
    grid, transform, before, cropped, chain = first
    check_pair(first, second)
    after = second[2]
    meshes = load_step_meshes(step, digest, scale, .015)
    verify_roi_contains_meshes(scope, meshes)
    target = voxelize_solids(meshes, grid, transform)
    excluded = scope_exclusions(grid, transform, scope, (scope_file or step).parent, target, .015)
    result, samples = differences(grid, transform, before, after, target, excluded, request.get('screen_mm', .2))
    automatic = []
    if request.get('auto_passages', True):
        from build123d import import_step
        automatic = through_axes(list(import_step(step).faces()), scale)
    for name, stock in [('baseline', before), ('candidate', after)]:
        result[name] = evaluate(grid, transform, target, stock, excluded, cropped, request, automatic)
    result['new_blocked_intervals'] = new_plugs(result['baseline'], result['candidate'])
    result['cluster_windows'] = cluster_windows(request, grid, transform, before, after, target, excluded)
    result['trace'] = trace_changes(second[-1], samples)
    result['provenance'] = dict(step_sha256=digest, model_scale=scale, pitch_mm=grid.pitch,
        scope_sha256=file_hash(scope_file) if scope_file else None,
        baseline_columns_sha256=chain[-1]['sha'], candidate_columns_sha256=second[-1][-1]['sha'],
        baseline_snapshots=len(chain), candidate_snapshots=len(second[-1]),
        baseline_operations=[op for s in chain for op in s['ids']],
        candidate_operations=[op for s in second[-1] for op in s['ids']])
    result['limitations'] = [
        'One native grid, same blank and STEP. Check intent, tab masks, setups and order separately.',
        'Trace samples new deep loss first. A group of operations only localizes the interval. Use one completed snapshot per cut for attribution. Reorientation can affect occupancy.',
        'Cluster windows are bounding boxes and can overlap. A clear sampled disk or release screen does not certify fit, strength or machining safety.']
    return result


def endpoint(path, digest, scope):
    chain = []
    seen = set()
    while True:
        path = path.resolve()
        if path in seen or len(chain) >= 256:
            raise ValueError('Cyclic or overlong stock lineage')
        seen.add(path)
        meta = json.loads(path.read_text('utf-8-sig'))
        chain.append(dict(path=path, sha=meta['sha256'], ids=meta['completion']['path_ids']))
        if not meta.get('seed'):
            break
        path = Path(meta['seed']['source_snapshot_path'])
        if not path.is_absolute():
            raise ValueError('Keep absolute source_snapshot_path for every incoming stock')
    chain.reverse()
    prior = None
    for item in chain:
        record, columns = read_snapshot(item['path'])
        if record['source_sha256'] != digest or record['sha256'] != item['sha']:
            raise ValueError('Snapshot source or payload changed')
        validate_captured_frame(record, digest)
        if record.get('rotary') or record.get('stock_mode') == 'rotary':
            raise ValueError('Compare ordinary rectangular stock only')
        item['bounds']=record['engine_bounds_mm']
        item['pose']=record['engine_to_source_column_major']
        item['pitch']=record['meta']['pitch_mm']
        validate_snapshot_step(record, {'operation_ids': item['ids']}, prior)
        prior = record
    transform = rigid_transform(record['engine_to_source_column_major'])
    grid, columns, crop = comparison_lattice(record, columns, transform, scope)
    return grid, transform, native_material(columns, grid), crop, chain


def check_pair(first, second):
    a, ma, _, ca, _ = first
    b, mb, _, cb, _ = second
    # Reorientation must start with the same physical blank even if checkpoints differ.
    for i in (0,-1):
        x,y=first[-1][i],second[-1][i]
        if (x['bounds']!=y['bounds'] or x['pitch']!=y['pitch'] or
                not np.allclose(x['pose'],y['pose'],atol=1e-5,rtol=0)):
            raise ValueError('Different starting or ending stock pose, blank or pitch')
    if (a.shape != b.shape or abs(a.pitch-b.pitch) > 1e-8 or not np.allclose(a.low,b.low,atol=1e-5,rtol=0)
            or not np.allclose(ma,mb,atol=1e-5,rtol=0) or ca != cb):
        raise ValueError('Compare the same final pose, blank and pitch without resampling')


def differences(grid, transform, a, b, target, exclude, screen):
    voxel = float(grid.pitch**3)
    def volume(mask):
        return round(float(np.count_nonzero(mask))*voxel, 6)
    result = dict(screen_mm=screen, new_excess_mm3=volume(b & ~a & ~target & ~exclude),
                  cleared_excess_mm3=volume(a & ~b & ~target & ~exclude))
    samples = np.empty((0,3))
    for label, mask in [('new_loss', a & ~b & target), ('recovered', b & ~a & target)]:
        if np.count_nonzero(mask) > 8000000:
            raise ValueError('Large target change. Check setup and compare earlier checkpoints.')
        ids = np.argwhere(mask)
        depth = distances(ids,target,grid.pitch,np.inf) if len(ids) else np.empty(0)
        deep = depth > screen+1e-7
        result[label+'_mm3'] = volume(mask)
        result[label+'_deep_mm3'] = volume(deep)
        result[label+'_max_depth_mm'] = round(float(depth.max(initial=0)),6)
        if len(ids):
            focus = grid.low+(ids[depth.argmax()]+.5)*grid.pitch
            result[label+'_focus_mm'] = transform_points(focus[None,:],transform)[0].round(5).tolist()
            if label == 'new_loss':
                rows = evenly(ids[deep] if deep.any() else ids,4096)
                samples = transform_points(grid.low+(rows+.5)*grid.pitch,transform)
    return result,samples


def evaluate(grid, transform, target, stock, excluded, crop, q, automatic):
    ok = np.count_nonzero(target & stock)
    excess = np.count_nonzero(stock & ~target & ~excluded)
    count = np.count_nonzero(target)
    checks, part = assess_stock(grid,transform,target,stock,q.get('tabs',[]),crop)
    info = part_metrics(target,stock,excluded,part,grid.pitch,checks[0])
    plugs, info_passages = passage_checks(grid,transform,target,stock,q.get('passages',[]),automatic)
    runs = [dict(axis=d['axis'],center_mm=d['center_mm'],diameter_mm=d['diameter_mm'],blocked_mm=d['blocked_mm'],
                 index_min=pts.min(0).tolist(),index_max=pts.max(0).tolist()) for d,pts in plugs]
    return dict(scoped_iou=ok/(count+excess),excess_mm3=round(float(excess*grid.pitch**3),6),
                missing_mm3=round(float((count-ok)*grid.pitch**3),6),**info,release=checks[0],
                passage_checks=info_passages,blocked_intervals=runs)


def new_plugs(a,b):
    return [p for p in b['blocked_intervals'] if not any(
        p['axis']==o['axis'] and p['center_mm']==o['center_mm'] and p['diameter_mm']==o['diameter_mm']
        and np.all(np.array(p['index_min'])>=o['index_min']) and np.all(np.array(p['index_max'])<=o['index_max'])
        for o in a['blocked_intervals'])]


def cluster_windows(q, grid, transform, a, b, target, exclude):
    if not q.get('baseline_clusters_path'):
        return []
    report=json.loads(Path(q['baseline_clusters_path']).read_text('utf-8-sig'))
    if report['provenance']['model_scale'] != q.get('model_scale',1):
        raise ValueError('Different baseline model scale')
    if report['provenance']['final_snapshot_sha256']!=file_hash(Path(q['baseline_path'])):
        raise ValueError('Cluster report does not match baseline manifest')
    windows=[]
    for f in report['findings'][:64]:
        lo,hi=roi_crop(grid,transform,f['bounds_mm'])
        sl=tuple(map(slice,lo,hi))
        valid=~exclude[sl]
        t=target[sl]
        def in_box(stock):
            return round(float(np.count_nonzero((stock[sl]!=t)&valid)*grid.pitch**3),6)
        x,y=in_box(a),in_box(b)
        windows.append(dict(id=f['id'],kind=f['kind'],baseline_mm3=x,candidate_mm3=y,
                            change='improved' if x>y else 'worsened' if x<y else 'unchanged'))
    return windows


def trace_changes(chain, pts):
    if not len(pts):
        return []
    present = np.ones(len(pts),bool)
    trace=[]
    for item in chain:
        record, columns=read_snapshot(item['path'])
        if record['sha256']!=item['sha']:
            raise ValueError('Snapshot changed during tracing')
        current=sample_native_points(columns,record,pts)
        if np.any(current!=present):
            trace.append(dict(snapshot=item['path'].name, operation_ids=item['ids'],samples=len(pts),
                              lost=int((present&~current).sum()),reappeared=int((current&~present).sum())))
        present=current
    return trace
