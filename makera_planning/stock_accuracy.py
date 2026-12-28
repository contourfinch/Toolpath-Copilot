"""Compare verified completed stock with the original STEP in its recorded frame."""
import hashlib
import json
import math
import numpy as np
from scipy.ndimage import binary_erosion
from scipy.spatial import cKDTree
from .native_stock import INDEPENDENT_STAGES, independent_stage_results, read_snapshot_chain, snapshot_files
from . import stock_voxelization
from .stock_checks import assess_stock, part_metrics
from .stock_voxelization import (Lattice, box_mask, load_step_meshes, native_material,
                                 native_voxel_count, sample_native_material, rigid_transform, roi_crop, transform_points, voxelize_solids)


def compare_plan(plan_path, step_path, scope_path, tolerance=.2, deflection=.015, progress=None, cluster_review=None, tabs=None):
    plan, plan_digest = read_bound_json(plan_path)
    scope, scope_digest = read_bound_json(scope_path)
    # For single-setup measurements the native manifest independently binds the STEP.
    # Preserve the submitted plan and digest, including omissions, in the audit trail.
    source_hash = file_hash(step_path)
    inferred = {}
    if 'source_sha256' not in plan or 'units' not in plan:
        stock = plan.get('native_stock', {})
        if (len(plan.get('steps', [])) != 1 or len(stock.get('results', [])) != 1 or
                stock.get('combination') or plan.get('placement_model_scale', 1) != 1):
            raise ValueError('Provide source_sha256 from the original STEP and units="mm" in the comparison plan')
        inferred = {k:v for k,v in (('source_sha256',source_hash),('units','mm')) if k not in plan}
        plan = dict(plan, **inferred)
    if plan['source_sha256'] != source_hash or plan.get('units') != 'mm':
        raise ValueError('Guide source identity or units differ from the original STEP')
    column_stamps = {}
    independent = plan['native_stock'].get('combination') == INDEPENDENT_STAGES
    stages = None
    if independent:
        stages, chain = independent_stage_stock(plan, plan_path.parent, column_stamps)
        record, columns = stages[-1]
    else:
        record, columns, chain = final_stock(plan, plan_path.parent, column_stamps)
    if progress:
        progress('Validated final cumulative native setup chain')
    transform = rigid_transform(record['engine_to_source_column_major'])
    grid, columns, crop = comparison_lattice(record, columns, transform, scope)
    if independent and crop:
        raise ValueError('Independent-stage intersection does not support cropped lattices')
    scale = plan.get('placement_model_scale', 1)
    meshes = load_step_meshes(step_path, source_hash, scale, deflection)
    verify_roi_contains_meshes(scope, meshes)
    target = voxelize_solids(meshes, grid, transform)
    if progress:
        progress('Voxelized original STEP on native stock lattice')
    stock = native_material(columns, grid)
    del columns
    if independent:
        for stage_record, stage_columns in stages[:-1]:
            stock &= sample_native_material(stage_columns, stage_record, grid, transform)
    excluded = scope_exclusions(grid, transform, scope, scope_path.parent, target, deflection)
    metrics = measure_accuracy(target, stock, excluded, grid.pitch, tolerance)
    if crop:
        add_outside_crop(metrics, crop, np.count_nonzero(stock), grid.pitch)
    metrics['exact_step_solid_volume_sum_mm3'] = sum(m[2] for m in meshes)
    metrics['solid_count'] = len(meshes)
    if len(meshes) == 1:
        metrics['target_raster_volume_delta_mm3'] = metrics['target_mm3'] - meshes[0][2]
        metrics['target_raster_volume_delta_pct'] = 100*metrics['target_raster_volume_delta_mm3']/meshes[0][2]
    if progress:
        progress('Completed volume and exposed-surface measurements')
    tabs = cluster_review[0].get('tabs',[]) if cluster_review else (tabs or [])
    checks, part_excess = assess_stock(grid,transform,target,stock,tabs,crop)
    metrics.update(part_metrics(target,stock,excluded,part_excess,grid.pitch,checks[0]))
    layers = overlay_layers(meshes, grid, transform, target, stock, excluded, part_excess)
    del part_excess
    snapshot = plan_path.parent / chain[-1]['snapshot_file']
    provenance = {
        'step_path': str(step_path), 'step_sha256': source_hash, 'model_scale': scale,
        'scope_path': str(scope_path), 'scope_sha256': scope_digest,
        'guide_plan_path': str(plan_path), 'guide_plan_sha256': plan_digest,
        **({'inferred_plan_fields':inferred} if inferred else {}),
        'guide_setups': guide_setup_poses(plan),
        'final_snapshot_path': str(snapshot), 'final_snapshot_sha256': chain[-1]['manifest_sha256'],
        'final_columns_sha256': record['sha256'], 'engine_to_source_column_major':record['engine_to_source_column_major'],
        'final_source_to_world_column_major':record['source_to_world_column_major'],
        'final_guide_pose_matches_native_world':bool(np.allclose(
            record['source_to_world_column_major'],plan['steps'][-1]['part_to_cam_column_major'],
            rtol=0,atol=1e-5)) if 'part_to_cam_column_major' in plan['steps'][-1] else None,
        'engine_bounds_mm':record['engine_bounds_mm'], 'grid_shape_xyz':crop['full_shape_xyz'] if crop else grid.shape,
        'lattice_crop':{k:v for k,v in crop.items() if k!='full_stock_cells'} if crop else None,
        'tessellation_absolute_deflection_mm':deflection, 'tessellation_angular_deflection_rad':.1,
        'method':'Closed solid triangle parity at native dexel XY centres and Z voxel centres, source-frame rigid transform, solids unioned.',
        'surface_method':'Symmetric nearest opposite exposed voxel-face centre distances, pooled in proportion to physical face area. Physical surfaces are extracted before exclusion, then faces adjacent to excluded cells are omitted. No faces are introduced at the ROI or mask cut planes.',
        'measurement_limitations':'Voxel and triangle sampling approximate thin features and curved surfaces. Surface results describe eligible surfaces only. Tolerance is a reporting distance, not a machining acceptance criterion. Stock is simulated and includes native seed-transfer approximations.',
        'chain':chain,
        **({'stage_combination':{'kind':INDEPENDENT_STAGES,'blank_stage':plan['native_stock']['blank_stage'],
            'method':'Each stage was simulated from its own enclosing preview blank. Removal is subtractive, so final material is the intersection of every stage result sampled at final-lattice cell centres.',
            'limitations':'Exact only when every preview blank encloses the physical blank. Earlier stages are sampled at their nearest native column and native Z intervals, which adds up to one native cell of resampling error at stage boundaries.'}}
           if independent else {})
    }
    overlay_scope = {**scope,'note':'Error and excluded-stock layers show boundary voxel centres. Each layer displays at most 100,000 evenly indexed samples. The numerical measures use the full recorded lattice.'}
    fingerprints = [(plan_path,plan_digest), (scope_path,scope_digest), (step_path,source_hash)]
    fingerprints.extend((scope_path.parent / f['path'], f['sha256']) for f in scope.get('exclude_step_files', []))
    fingerprints.extend((plan_path.parent / c['snapshot_file'], c['manifest_sha256']) for c in chain)
    if cluster_review:
        from .stock_clusters import analyze
        options,output = cluster_review
        analyze(options,output,dict(metrics=metrics,provenance=provenance),grid,transform,target,stock,excluded,checks,layers["target"])
    verify_inputs_unchanged(fingerprints, column_stamps)
    return ({'metrics':metrics,'scope':scope,'provenance':provenance,'release':checks[0],'tabs':tabs},
            {'title':plan.get('title','Stock accuracy'), 'scope':overlay_scope,
             'metrics':metrics,'layers':layers})


def comparison_lattice(record, columns, transform, scope):
    """Use the full native lattice, or above the voxel cap, the window around the evaluated ROI.

    Cells outside an ROI are excluded from scoped scores, so cropping leaves IoU, excess,
    overcut and surface measures unchanged. Whole-blank volumes are completed from columns.
    """
    try:
        return Lattice.from_snapshot(record), columns, None
    except ValueError as error:
        if 'exceed' not in str(error) or not scope.get('roi_bounds_mm'):
            raise
    full = Lattice.from_snapshot(record, max_voxels=float('inf'))
    start, stop = roi_crop(full, transform, scope['roi_bounds_mm'])
    shape = tuple(int(n) for n in stop-start)
    if math.prod(shape) > stock_voxelization.MAX_VOXELS:
        raise ValueError('Native voxel dimensions exceed supported range, even cropped to the evaluation ROI')
    grid = Lattice(full.low + start*full.pitch, full.pitch, shape)
    crop = {'full_shape_xyz': list(full.shape), 'start_index_xyz': start.tolist(), 'shape_xyz': list(shape),
            'full_stock_cells': native_voxel_count(columns, full),
            'reason': 'Full native lattice exceeds the voxel cap; measured on the engine-axis window around the evaluation ROI plus two excluded cells.',
            'limitations': 'Stock outside the window is counted from native columns as excluded stock. Surface coverage areas cover the window only.'}
    return grid, np.ascontiguousarray(columns[start[1]:stop[1], start[0]:stop[0]]), crop


def add_outside_crop(metrics, crop, inside_cells, pitch):
    outside = crop['full_stock_cells'] - inside_cells
    if outside < 0:
        raise ValueError('Cropped stock count exceeds the full native stock')
    volume = pitch**3
    target = metrics['target_mm3']/volume
    intersection = metrics['intersection_mm3']/volume
    raw_excess = crop['full_stock_cells'] - intersection
    metrics['excluded_stock_mm3'] += outside*volume
    metrics['raw_full_blank'].update(iou=float(intersection/(target+raw_excess)), excess_mm3=float(raw_excess*volume),
                                     stock_mm3=crop['full_stock_cells']*volume)
    crop['outside_window_stock_mm3'] = outside*volume


def file_hash(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read_bound_json(path):
    data = path.read_bytes()
    return json.loads(data.decode('utf-8-sig')), hashlib.sha256(data).hexdigest()


def verify_inputs_unchanged(fingerprints, column_stamps):
    for path, digest in fingerprints:
        if file_hash(path) != digest.lower():
            raise ValueError(f'Accuracy input changed during measurement: {path}')
    for path, stamp in column_stamps.items():
        if file_stamp(path) != stamp:
            raise ValueError(f'Native stock payload changed during measurement: {path}')


def file_stamp(path):
    s = path.stat()
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def final_stock(plan, base, column_stamps=None):
    rows = plan['native_stock']['results']
    if not rows or [r['after_step'] for r in rows] != [s['id'] for s in plan['steps']]:
        raise ValueError('Native stock chain must cover all physical setups in order')
    prior, audit = None, []
    for row, step in zip(rows, plan['steps']):
        manifests = {}
        for name in snapshot_files(row):
            manifest_path = base / name
            captured, digest = read_bound_json(manifest_path)
            manifests[name] = digest
            validate_captured_frame(captured, plan['source_sha256'])
            if column_stamps is not None:
                # The chain reader verifies the uncompressed payload hash. Check file
                # identity and modification time for later edits without inflating it again.
                payload_path = manifest_path.parent / captured['columns_file']
                column_stamps.setdefault(payload_path, file_stamp(payload_path))
        record, columns, segments = read_snapshot_chain(base, row, step, prior, plan['source_sha256'])
        for item in segments:
            if manifests[item['snapshot_file']] != item['manifest_sha256']:
                raise ValueError('Native snapshot manifest changed during accuracy comparison')
            audit.append(dict(item, setup=step['id']))
        prior = record
    return record, columns, audit


def independent_stage_stock(plan, base, column_stamps):
    """Read unseeded per-stage results whose preview blanks enclose the physical blank.

    Mixed rotary/3-axis processes cannot reload native stock across modes. Each stage
    then starts from its own blank, and the physical result is their intersection.
    """
    for row in plan['native_stock']['results']:
        for name in snapshot_files(row):
            captured, _ = read_bound_json(base / name)
            validate_captured_frame(captured, plan['source_sha256'])
            payload_path = (base / name).parent / captured['columns_file']
            column_stamps.setdefault(payload_path, file_stamp(payload_path))
    independent = independent_stage_results(plan, base)
    audit = [dict(item, setup=step['id']) for step, (_, _, segments) in zip(plan['steps'], independent['stages'])
             for item in segments]
    return [(record, columns) for record, columns, _ in independent['stages']], audit


def validate_captured_frame(record, source_hash):
    seed = record.get('seed') or {}
    if 'source_frame_sha256' in seed and seed['source_frame_sha256'] != source_hash:
        raise ValueError('Native stock seed source frame differs from original STEP')
    to_world = rigid_transform(record['source_to_world_column_major'])
    to_source = rigid_transform(record['engine_to_source_column_major'])
    # Native export derives engine-to-source from the inverse model pose and
    # a renderer translation. The composition has no rotation, in every setup.
    if not np.allclose((to_world @ to_source)[:3,:3], np.eye(3), rtol=0, atol=1e-6):
        raise ValueError('Native stock frame rotations disagree with captured source pose')


def guide_setup_poses(plan):
    poses = []
    for step in plan['steps']:
        physical = {'id': step['id']}
        for field in ('part_to_cam_column_major', 'part_to_fixture_column_major'):
            matrix = step.get(field)
            if matrix is not None:
                rigid_transform(matrix)
            physical[field] = matrix
        poses.append(physical)
    return poses


def verify_roi_contains_meshes(scope, meshes):
    roi = scope.get('roi_bounds_mm')
    if roi:
        for vertices, _, _ in meshes:
            if np.any(vertices.min(axis=0) < np.asarray(roi['min'])-1e-5) or np.any(
                    vertices.max(axis=0) > np.asarray(roi['max'])+1e-5):
                raise ValueError('Evaluation ROI clips target geometry')


def scope_exclusions(grid, transform, scope, base, target, deflection):
    roi = scope.get('roi_bounds_mm')
    excluded = ~box_mask(grid, transform, roi) if roi else np.zeros(grid.shape, dtype=bool)
    if np.any(excluded & target):
        raise ValueError('Evaluation ROI clips occupied target voxels')
    for bounds in scope.get('exclude_boxes_mm', []):
        excluded |= box_mask(grid, transform, bounds)
    for item in scope.get('exclude_step_files', []):
        meshes = load_step_meshes(base/item['path'], item['sha256'], item.get('model_scale', 1), deflection)
        excluded |= voxelize_solids(meshes, grid, transform, require_containment=False)
    excluded[target] = False
    return excluded


def measure_accuracy(target, stock, excluded, pitch, tolerance_mm=.2):
    if (stock.shape != target.shape or excluded.shape != target.shape or target.ndim != 3
            or any(a.dtype != bool for a in (target,stock,excluded))):
        raise ValueError('Expected boolean occupancy masks on a shared XYZ lattice')
    if not math.isfinite(pitch) or pitch <= 0 or not math.isfinite(tolerance_mm) or tolerance_mm < 0:
        raise ValueError('Invalid pitch or distance tolerance')
    if not target.any():
        raise ValueError('STEP has no occupied samples at this resolution')
    # Even a supplied mask which overlaps solid CAD cannot erase missing material.
    if np.any(excluded & target):
        excluded = excluded & ~target
    target_count = np.count_nonzero(target)
    intersection = np.count_nonzero(target & stock)
    raw_excess = np.count_nonzero(stock)-intersection
    ignored = np.count_nonzero(stock & excluded)
    excess = raw_excess-ignored
    missing = target_count-intersection
    volume = pitch**3
    result = {'pitch_mm':pitch, 'tolerance_mm':tolerance_mm,
              'target_mm3':target_count*volume, 'intersection_mm3':intersection*volume,
              'iou':intersection/(target_count+excess), 'scoped_iou':intersection/(target_count+excess), 'excess_mm3':excess*volume,
              'overcut_mm3':missing*volume, 'excluded_stock_mm3':ignored*volume,
              'excess_pct_target':100*excess/target_count, 'overcut_pct_target':100*missing/target_count,
              'raw_full_blank':{'iou':intersection/(target_count+raw_excess),
                                'excess_mm3':raw_excess*volume,'overcut_mm3':missing*volume,
                                'stock_mm3':np.count_nonzero(stock)*volume}}
    return {**result, **surface_accuracy(target, stock, excluded, pitch, tolerance_mm)}


def surface_accuracy(target, stock, excluded, pitch, tolerance):
    target_points, target_total = exposed_faces(target, excluded, pitch)
    stock_points, stock_total = exposed_faces(stock, excluded, pitch)
    support = {}
    for label, points, total in [('target',target_points,target_total),('stock',stock_points,stock_total)]:
        support[label] = {'full_area_mm2':total*pitch**2,'eligible_area_mm2':len(points)*pitch**2,
                          'area_fraction':len(points)/total if total else None}
    if not len(target_points) or not len(stock_points):
        return {'surface_p95_mm':None,'within_tolerance':None,'surface_coverage':support,
                'surface_unknown_reason':'One or both surfaces have no eligible face samples'}
    ts = cKDTree(stock_points).query(target_points, workers=4)[0]
    st = cKDTree(target_points).query(stock_points, workers=4)[0]
    combined = np.concatenate((ts, st))
    return {'surface_p95_mm':float(np.quantile(combined,.95,method='inverted_cdf')),
            'within_tolerance':float(np.mean(combined <= tolerance+1e-12)), 'surface_coverage':support,
            'surface_target_to_stock_p95_mm':float(np.quantile(ts,.95,method='inverted_cdf')),
            'surface_stock_to_target_p95_mm':float(np.quantile(st,.95,method='inverted_cdf'))}


def exposed_faces(material, excluded, pitch):
    points, total = [], 0
    for axis in range(3):
        data, mask = np.moveaxis(material, axis, 0), np.moveaxis(excluded, axis, 0)
        other = [i for i in range(3) if i != axis]
        for k in range(len(data)+1):
            left = data[k-1] if k else False
            right = data[k] if k < len(data) else False
            face = left ^ right
            total += np.count_nonzero(face)
            if k:
                face &= ~mask[k-1]
            if k < len(data):
                face &= ~mask[k]
            u, v = np.nonzero(face)
            if len(u):
                xyz = np.empty((len(u),3))
                xyz[:,axis], xyz[:,other[0]], xyz[:,other[1]] = k*pitch, (u+.5)*pitch, (v+.5)*pitch
                points.append(xyz)
    return (np.concatenate(points) if points else np.empty((0,3))), total


def overlay_layers(meshes, grid, transform, target, stock, excluded, part_excess=None):
    vertices, triangles, offset = [], [], 0
    for points, indices, _ in meshes:
        vertices.append(points)
        triangles.append(indices+offset)
        offset += len(points)
    layers = {'target':{'positions':np.concatenate(vertices).round(5).ravel().tolist(),
                        'indices':np.concatenate(triangles).ravel().tolist()}}
    masks = [('excess',stock & ~target & ~excluded),('overcut',target & ~stock),('excluded',stock & excluded)]
    if part_excess is not None:
        masks.extend([('part_excess',part_excess),('scoped_waste',masks[0][1] & ~part_excess)])
    for key, mask in masks:
        ids = np.flatnonzero(mask & ~binary_erosion(mask))
        total = len(ids)
        if total > 100_000:
            ids = ids[np.linspace(0,total-1,100_000,dtype=int)]
        xyz = np.column_stack(np.unravel_index(ids,grid.shape))
        source = transform_points(grid.low+(xyz+.5)*grid.pitch,transform)
        layers[key] = {'kind':'points','positions':source.round(5).ravel().tolist(),'size_mm':grid.pitch,
                       'boundary_sample_count':total,'displayed_count':len(ids)}
    return layers
