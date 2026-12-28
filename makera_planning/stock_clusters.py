"""Rank local discrepancies on a validated, full-resolution stock comparison."""
from collections import Counter
from pathlib import Path
import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
from .stock_accuracy import exposed_faces, file_hash
from .stock_voxelization import transform_points
from .stock_checks import through_axes, passage_checks
from .cluster_views import write_views
from .cluster_triage import enrich


def analyze(options, output, report, grid, transform, target, stock, excluded, release_data, mesh):
    from build123d import import_step
    p = report['provenance']
    path = Path(p['step_path'])
    faces = list(import_step(path).faces())
    findings = []
    release_result,tabs,contacts,detached = release_data
    for pts in contacts:
        findings.append(('extra_connection',pts,{}))
    automatic = through_axes(faces,p['model_scale']) if options.get('auto_passages',True) else []
    passages,checks = passage_checks(grid,transform,target,stock,options.get('passages',[]),automatic)
    checks['blocked_intervals'] = len(passages)
    for details,pts in passages:
        findings.append(('blocked_passage',pts,details))
    summary = {}
    threshold = options.get('screen_mm',.2)
    for name in ('missing','excess'):
        delta = target&~stock if name=='missing' else stock&~target&~excluded
        detached_count = 0
        if name=='excess' and detached is not None:
            detached_count = int((delta&detached).sum())
            delta &= ~detached
        summary[name],groups = segment(delta,target,stock,grid.pitch,name,threshold,options)
        if name=='excess':
            summary[name]['detached_voxels'] = detached_count
            summary[name]['voxels'] += detached_count
        findings.extend(groups)
        del delta
    findings.sort(key=lambda f:(PRIORITY[f[0]],-f[2].get('full_count',len(f[1]))))
    # Reserve one representative per family before filling the remaining budget.
    first = {}
    for i,group in enumerate(findings):
        first.setdefault(group[0],i)
    findings = [g for i,g in sorted(enumerate(findings),key=lambda x:(
        0 if PRIORITY[x[1][0]]==0 else 1 if x[0] in first.values() else 2,x[0]))]
    limit = options.get('limit',24)
    matcher = FaceMatcher(faces,p['model_scale'])
    records,samples = [],{}
    previews = []
    selected = findings[:limit]
    if selected:
        # Sampling only for region depth summaries. The full-grid screen above is exact.
        surface,_ = exposed_faces(target,np.zeros_like(target),grid.pitch)
        tree = cKDTree(surface)
    for kind,points,detail in selected:
        depth = tree.query((evenly(points,512)+.5)*grid.pitch,workers=4)[0]
        detail['target_distance_sample_mm'] = dict(count=len(depth),p95=round(float(np.percentile(depth,95)),4),
                                                  maximum=round(float(depth.max()),4))
        row,probe = describe(kind,points,detail,grid,transform,matcher,options)
        row['id'] = 'C%03d'%(len(records)+1)
        records.append(row)
        samples[row['id']] = probe
    # Keep the ranked MCP/trace budget independent from the whole-model map.
    for i,(kind,points,detail) in enumerate(findings[limit:],1):
        row,probe = describe(kind,points,detail,grid,transform,None,options)
        row['id'] = 'V%03d'%i
        previews.append((row,evenly(probe,512)))
    if file_hash(path)!=p['step_sha256']:
        raise ValueError('Source changed during cluster review')
    review = dict(version=1,units='mm',frame='scaled STEP',pitch_mm=grid.pitch,screen_mm=threshold,
                  provenance=p,metrics=report['metrics'],release=release_result,passage_checks=checks,
                  summary=summary,findings=records,additional_findings=len(findings)-len(records),
                  options=options,limitations=LIMITS)
    enrich(review,samples,faces,[row for row,_ in previews])
    write_views(output,review,samples,grid,transform,target,stock,excluded,tabs,mesh,previews)
    return review


PRIORITY = dict(extra_connection=0,blocked_passage=0,missing_core=1,edge_loss=2,
                excess_core=2,shallow_missing=3,shallow_excess=4)
ACTIONS = dict(
    extra_connection='Check exterior toolpath boundaries here. Virtually remove only the intended tabs and verify release.',
    blocked_passage='Inspect the passage through the wall independently of any accepted wider recess.',
    missing_core='Trace the first loss and replace the offending path if confirmed. Additional cutting cannot restore stock.',
    edge_loss='Check thin edges in adjacent sections and confirm wall continuity.',
    excess_core='Check whether this touches the part, is intentional waste, or needs a reachable local cleanup.',
    shallow_missing='Check face offsets and critical dimensions before classifying as finish.',
    shallow_excess='Check for repeated ledges or fit requirements before downranking.')
LIMITS = ['Simulated voxel samples only. No tolerance, strength, or machining approval.',
          'Screening distances use voxel centers and nearest exposed face centers. Thin features need separate checks.',
          'A core is the region beyond the threshold. Diagnostic regions can overlap. Use original metrics for totals.',
          'Passage discovery checks aligned cylindrical, open-through disks. Supply intended intervals for blind or offset openings.',
          'Virtual release uses only explicit boxes, six-connected material and grid-axis translations without fixture collision checks.',
          'Face numbers are one-based source STEP import indices, not Studio selections. Votes can tie at edges.']


def segment(delta,target,stock,pitch,name,threshold,options):
    """Split thinly joined regions at depth. Retain shallow families and raw totals."""
    labels,n = ndi.label(delta)
    info = dict(voxels=int(delta.sum()),components=n)
    if not n:
        return dict(info,core_voxels=0,largest_region_mm3=[]),[]
    sizes = np.bincount(labels.ravel())
    info['largest_region_mm3'] = [round(float(x*pitch**3),5) for x in np.sort(sizes[1:])[::-1][:8]]
    del labels
    # Finish even when an ROI contains a large surrounding blank. The
    # dominant allocation must not scale as three int64s per stock cell.
    if name=='excess' and info['voxels']>8000000:
        return large_excess(delta,target,pitch,threshold,options,info)
    cells = np.argwhere(delta).astype(np.int32)
    distance = distances(cells,target,pitch,threshold if name=='excess' else np.inf)
    core = distance>threshold+1e-7
    if name=='missing':
        info['max_depth_in_target_mm'] = round(float(distance.max()),5)
    info['core_voxels'] = int(core.sum())
    min_cells = max(1,int(np.ceil(options.get('min_core_mm3',.01)/pitch**3-1e-6)))
    limit = options.get('limit',24)
    groups = []
    def add(mask,kind,minimum,cap):
        if not mask.any():
            return
        coords = cells[mask]
        region = np.zeros_like(delta)
        region[tuple(coords.T)] = True
        labels,count = ndi.label(region)
        info[kind+'_components'] = count
        ids = labels[tuple(coords.T)]
        counts = np.bincount(ids)
        eligible = np.flatnonzero(counts>=minimum)
        selected = eligible[np.argsort(-counts[eligible],kind='stable')[:cap]]
        info[kind+'_screened_out'] = count-len(selected)
        for label in selected:
            pts = coords[ids==label]
            pieces = split_necks(pts,pitch,options.get('split_neck_mm')) if kind.endswith('_core') else [pts]
            for piece in pieces:
                groups.append((kind,piece,dict(parent_voxels=len(pts)) if len(pieces)>1 else {}))
    add(core,name+'_core',min_cells,limit)
    if name=='missing':
        edge = distances(cells,stock,pitch,np.inf)
        info['max_gap_to_stock_mm'] = round(float(edge.max()),5) if np.isfinite(edge.max()) else None
        add((edge>threshold+1e-7)&~core,'edge_loss',1,min(limit,6))
    # Keep the largest shallow bands without counting the skins of deep clusters twice.
    if name=='missing':
        shallow = (edge>threshold/2+1e-7)&(edge<=threshold+1e-7)&~core
        add(shallow if shallow.any() else (edge<=threshold+1e-7)&~core,'shallow_missing',min_cells,3)
    elif not core.any():
        add(~core,'shallow_excess',min_cells,3)
    return info,groups


def split_necks(points,pitch,width):
    """Marker watershed only on bounded, connected core boxes, preserving all cells."""
    if not width or len(points)<8:
        return [points]
    origin = points.min(0)-1
    shape = points.max(0)-origin+2
    if np.prod(shape)>4000000:
        return [points]
    pos = tuple((points-origin).T)
    mask = np.zeros(shape,bool)
    mask[pos] = True
    dist = ndi.distance_transform_edt(mask)
    seeds,count = ndi.label(dist>1e-6+width/(2*pitch))
    if not 2<=count<=32:
        return [points]
    # The outer mask has a higher barrier than any cell inside the region.
    cost = np.where(mask,254*(1-dist/dist.max()),255).astype('uint8')
    partition = ndi.watershed_ift(cost,seeds)[pos]
    if np.any(partition<1):
        return [points]
    return [points[partition==i] for i in np.unique(partition)]


def large_excess(delta,target,pitch,threshold,options,info):
    surface,_ = exposed_faces(target,np.zeros_like(target),pitch)
    tree = cKDTree(surface)
    core = np.zeros_like(delta)
    for i in range(len(delta)):
        a,b = np.nonzero(delta[i])
        if len(a):
            p = (np.column_stack((np.full(len(a),i),a,b))+.5)*pitch
            d = tree.query(p,distance_upper_bound=threshold+1e-6)[0]
            core[i,a,b] = d>threshold+1e-7
    labels,count = ndi.label(core)
    info.update(core_voxels=int(core.sum()),excess_core_components=count)
    groups = []
    sizes = np.bincount(labels.ravel())
    for i in np.argsort(-sizes[1:])[:options.get('limit',24)]+1:
        if sizes[i]*pitch**3<options.get('min_core_mm3',.01):
            continue
        chunks = []
        stride = max(1,int(sizes[i])//100000)
        for k,plane in enumerate(labels):
            a,b = np.nonzero(plane==i)
            if len(a):
                chunks.append(np.column_stack((np.full(len(a[::stride]),k),a[::stride],b[::stride])))
        groups.append(('excess_core',np.concatenate(chunks),dict(full_count=int(sizes[i]),sampled_bounds=True)))
    info['excess_core_screened_out'] = count-len(groups)
    return info,groups


def distances(cells,material,pitch,limit):
    surface,_ = exposed_faces(material,np.zeros_like(material),pitch)
    if not len(surface):
        return np.full(len(cells),np.inf)
    tree = cKDTree(surface)
    values = np.empty(len(cells))
    for start in range(0,len(cells),100000):
        pos = (cells[start:start+100000]+.5)*pitch
        values[start:start+len(pos)] = tree.query(pos,distance_upper_bound=limit+1e-6,workers=4)[0]
    return values


def evenly(points,count):
    return points[np.linspace(0,len(points)-1,min(count,len(points)),dtype=int)]


def describe(kind,points,detail,grid,transform,matcher,options):
    # The focus is an actual region cell, even for hollow or disconnected projections.
    centroid = points.mean(0)
    focus = points[np.argmin(np.sum((points-centroid)**2,axis=1))]
    probe = transform_points(grid.low+(evenly(points,4096)+.5)*grid.pitch,transform)
    center = transform_points(grid.low+(focus+.5)*grid.pitch,transform)
    minima,maxima = np.full(3,np.inf),np.full(3,-np.inf)
    for start in range(0,len(points),100000):
        xyz = transform_points(grid.low+(points[start:start+100000]+.5)*grid.pitch,transform)
        minima,maxima = np.minimum(minima,xyz.min(0)),np.maximum(maxima,xyz.max(0))
    half = abs(transform[:3,:3]).sum(1)*grid.pitch/2
    bounds = dict(min=(minima-half).round(6).tolist(),max=(maxima+half).round(6).tolist())
    votes = matcher.vote(evenly(probe,12)) if matcher else []
    suggestions,operations = [],[]
    disposition = 'review'
    for region in options.get('regions',[]):
        area = region['bounds_mm']
        if np.all(np.array(area['min'])<=maxima+half) and np.all(np.array(area['max'])>=minima-half):
            suggestions.append(region['label'])
            operations.extend(region.get('operation_ids',[]))
        if (not detail.get('sampled_bounds') and kind in ('excess_core','shallow_excess') and region.get('accepted_excess_reason')
                and np.all(area['min']<=minima-half) and np.all(area['max']>=maxima+half)):
            disposition = 'accepted excess only: '+region['accepted_excess_reason']
    priority = ['blocker','high','investigate','surface','surface'][PRIORITY[kind]]
    return dict(kind=kind,priority=priority if disposition=='review' else 'accepted',
                disposition=disposition,voxel_count=detail.get('full_count',len(points)),
                volume_mm3=round(float(detail.get('full_count',len(points))*grid.pitch**3),6),
                bounds_mm=bounds,focus_mm=center.round(5).tolist(),index=focus.tolist(),candidate_faces=votes,
                related_regions=suggestions,planned_operation_ids=list(dict.fromkeys(operations)),details=detail,next_check=ACTIONS[kind]),probe


class FaceMatcher:
    def __init__(self, faces, scale):
        self.faces,self.scale = faces,scale
        bounds = [face.bounding_box() for face in faces]
        self.lo = np.array([list(b.min) for b in bounds])
        self.hi = np.array([list(b.max) for b in bounds])

    def vote(self, probes):
        from build123d import Vertex
        votes = Counter()
        for point in probes/self.scale:
            dist = np.linalg.norm(np.maximum(0,np.maximum(self.lo-point,point-self.hi)),axis=1)
            vertex,best,ids = Vertex(*point),np.inf,[]
            for i in np.argsort(dist):
                if dist[i]>best+1e-5:
                    break
                actual = self.faces[i].distance_to(vertex)
                if actual<best-1e-5:
                    ids = []
                best = min(actual,best)
                if actual<=best+1e-5:
                    ids.append(int(i))
            votes.update(ids)
        return [dict(index=i+1,type=self.faces[i].geom_type.name,votes=n) for i,n in votes.most_common(5)]
