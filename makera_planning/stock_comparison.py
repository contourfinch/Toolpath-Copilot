"""Screen a finish pass using its incoming and completed native stock grids."""
import math
import numpy as np
from scipy.ndimage import distance_transform_edt
from .access import StockGrid
from .native_stock import (column_volume, read_snapshot, sample_columns,
                           validate_snapshot_endpoint, validate_snapshot_step)


def compare_snapshots(before_path, after_path, samples=None):
    before, initial_columns = read_snapshot(before_path)
    after, final_columns = read_snapshot(after_path)
    validate_comparison(before, after)
    bounds = before['engine_bounds_mm']
    native_pitch = before['meta']['pitch_mm']
    pitch = analysis_pitch(bounds, native_pitch)
    grid = StockGrid(bounds['min'], bounds['max'], pitch)
    initial = sample_columns(initial_columns, before['meta'], grid)
    final = sample_columns(final_columns, after['meta'], grid)
    result = measure_removed_stock(initial, final, grid, before['engine_to_source_column_major'])
    result['handoff']=column_changes(initial_columns,final_columns,before)
    if samples:
        result['contact_estimate']=estimate_contact(initial_columns,final_columns,after,samples)
    result.update(path_ids=after['completion']['path_ids'], native_pitch_mm=native_pitch,
                  analysis_spacing_mm=grid.spacing.tolist(),
                  removed_volume_mm3=column_volume(initial_columns,native_pitch)-column_volume(final_columns,native_pitch),
                  interpretation='Volume uses native intervals. Column delta sums removed vertical material and can include thin walls or waste, not instantaneous load. Thickness measures distance from removed sample centres to incoming air. Sampling can miss thin cuts. Cutter engagement and chip load require motion and tool geometry.')
    return result


def column_changes(before, after, record):
    """Sum native Z intervals per XY column, including disjoint layers."""
    def thickness(c):
        total=np.zeros(c.shape)
        for k in range(int(c['count'].max(initial=0))):
            mask=c['count']>k
            pair=c['segments'][:,:,k][mask]
            total[mask]+=pair[:,1].astype(float)-pair[:,0]
        return total
    change = thickness(before)-thickness(after)
    if change.min() < -.0001:
        raise ValueError('Column thickness increased across a consecutive finish')
    pitch=record['meta']['pitch_mm']
    y,x=np.unravel_index(change.argmax(), change.shape)
    low=record['engine_bounds_mm']['min']
    point=[low[0]+(x+.5)*pitch,low[1]+(y+.5)*pitch]
    positive=change[change>.0001]
    return dict(max_removed_column_mm=float(change.max(initial=0)),
                worst_engine_xy_mm=point if len(positive) else None,
                p95_changed_column_mm=float(np.percentile(positive,95)) if len(positive) else None,
                changed_area_mm2=float(len(positive)*pitch**2))


def estimate_contact(before,after,record,samples):
    frame=samples['frame']
    if (record['completion']['path_ids']!=[samples['id']] or
            not np.allclose(record['source_to_world_column_major'],frame['source_to_world_column_major'],rtol=0,atol=1e-5)):
        raise ValueError('Need matching single-cut endpoint and original STEP frame')
    extent=np.subtract(record['engine_bounds_mm']['max'],record['engine_bounds_mm']['min'])
    if not np.allclose(extent,[frame['stock_mm'][k] for k in ('length','width','height')],atol=.001,rtol=0):
        raise ValueError('Active stock dimensions differ from the snapshots')
    pitch=record['meta']['pitch_mm']
    radius=samples['diameter']/2
    n=int(math.ceil(radius/pitch))
    if n>128:
        raise ValueError('Cutter disk exceeds sampling budget')
    yy,xx=np.mgrid[-n:n+1,-n:n+1]
    air=cut=0
    for point in np.asarray(samples['points'])-frame['world_stock_min_mm']:
        x,y,z=point
        u=xx+int(np.floor(x/pitch))
        v=yy+int(np.floor(y/pitch))
        r2=((u+.5)*pitch-x)**2+((v+.5)*pitch-y)**2
        keep=(r2<=radius**2)&(u>=0)&(v>=0)&(u<before.shape[1])&(v<before.shape[0])
        if not keep.any():
            air+=1
            continue
        tip=z+radius-np.sqrt(np.maximum(0,radius**2-r2[keep])) if samples['ball'] else z
        def inside(c):
            cols=c[v[keep],u[keep]]
            total=np.zeros(len(cols))
            for i in range(int(cols['count'].max(initial=0))):
                p=cols['segments'][:,i]
                total+=np.where(cols['count']>i,np.maximum(0,np.minimum(p[:,1],z+samples['flute'])-np.maximum(p[:,0],tip)),0)
            return total
        initial=inside(before)
        if not np.any(initial>.0001):
            air+=1
        elif np.any(initial-inside(after)>.0001):
            cut+=1
    count=len(samples['points'])
    scale=samples['total']/count
    return dict(samples=count,likely_air_mm=air*scale,possible_cut_mm=cut*scale,
                unresolved_mm=(count-air-cut)*scale,
                basis='Equal travel samples on displayed line pairs against incoming and removed stock. Recuts can count as possible cuts. Grid, display decorations and endpoints limit the estimate. No time, force or collision classification.')


def validate_comparison(before, after):
    validate_snapshot_endpoint(before,before['completion']['path_ids'])
    validate_snapshot_step(after,{'operation_ids':after['completion']['path_ids']},before)
    for key in ('source_sha256', 'engine_bounds_mm', 'engine_to_source_column_major'):
        if not before.get(key) or before[key] != after.get(key):
            raise ValueError('Snapshots must use the same source, blank and setup frame')
    if before['meta']['pitch_mm'] != after['meta']['pitch_mm'] or after['seed']['readback_sha256'] != before['sha256']:
        raise ValueError('Comparison requires the identical incoming stock grid and verified seed bytes')


def analysis_pitch(bounds, native_pitch):
    extent = np.subtract(bounds['max'], bounds['min'])
    pitch = native_pitch
    while math.prod(int(math.ceil(length/pitch))+2 for length in extent) > 4_000_000:
        pitch *= 2
    return pitch


def measure_removed_stock(initial, final, grid, engine_to_source):
    if np.any(final & ~initial):
        raise ValueError('Later snapshot adds material in the comparison grid')
    removed = initial & ~final
    if not np.any(removed):
        return {'max_sampled_thickness_mm':None,'worst_source_xyz_mm':None,'removed_samples':0}
    # Padding supplies exterior air on all six faces, including a cut in a full blank.
    distance = distance_transform_edt(np.pad(initial,1),sampling=grid.spacing)[1:-1,1:-1,1:-1]
    distance[~removed] = 0
    worst = np.unravel_index(distance.argmax(),grid.shape)
    centre = [grid.centres[axis][index] for axis,index in enumerate(worst)]
    source = np.asarray(engine_to_source).reshape(4,4).T @ [*centre,1]
    return {'max_sampled_thickness_mm':float(distance[worst]), 'worst_source_xyz_mm':source[:3].tolist(),
            'removed_samples':int(removed.sum())}
