"""Screen ranked stock findings. All distances and directions use scaled STEP coordinates."""
import math
import numpy as np


def enrich(report, samples, faces=None, previews=()):
    """Same path for fresh reviews and offline replay of verified sample archives."""
    p = report['provenance']
    rotation = np.array(p['engine_to_source_column_major']).reshape(4, 4, order='F')[:3, :3]
    for row in report['findings']:
        points = np.asarray(samples[row['id']], dtype=float)
        regions = [r for r in report['options'].get('regions', []) if r['label'] in row['related_regions']]
        shape = measure(points, row, report['pitch_mm'], rotation)
        row['spread'] = shape
        if faces and row['candidate_faces']:
            shape['surface'] = surface(row, points, faces, p['model_scale'])
        if row['kind'] == 'blocked_passage':
            shape['passage_obstruction'] = 'plug' if row['details'].get('solid_planes') else 'partial'
        shape['alignment'] = alignments(shape, regions)
        row['functional'] = any(r.get('functional') for r in regions)
    triage = report['triage'] = prioritize(report)
    # V previews lack full samples and reliable depths. Keep a separate warning.
    triage['preview_risks'] = [r['id'] for r in previews if r['priority'] in ('high','blocker')
                               or r['kind']=='edge_loss' or any(region.get('functional')
                               and region['label'] in r['related_regions']
                               for region in report['options'].get('regions', []))]


def measure(points, row, pitch, rotation):
    if not 0 < len(points) <= 4096 or points.shape != (len(points), 3) or not np.isfinite(points).all():
        raise ValueError('Invalid cluster samples')
    delta = points - points.mean(axis=0)
    values, axes = np.linalg.eigh(delta.T @ delta / len(points))
    axes = axes[:, ::-1]
    sigma = np.sqrt(np.maximum(values[::-1], 0) + pitch**2 / 12)
    projection = delta @ axes
    spans = np.ptp(projection, axis=0) + pitch * np.abs(rotation.T @ axes).sum(axis=0)
    bounds = row['bounds_mm']
    length, width, thickness = sigma
    linear, planar, bulk = 1-width/length, (width-thickness)/length, thickness/length
    shape = 'ridge' if width/length <= .35 else 'sheet' if thickness/width <= .3 else 'bulk'
    if len(points) < 6:
        shape = 'unresolved'
    elif width/length > .75 and len(points) >= 24 and thickness/width < .8:
        x, y = projection[:, :2].T
        radius = np.hypot(x, y)
        bins = np.histogram(np.arctan2(y, x), bins=16, range=(-math.pi, math.pi))[0]
        if np.count_nonzero(bins) >= 14 and np.percentile(radius, 5) > .6 * np.percentile(radius, 95):
            shape = 'ring'
    fill = row['volume_mm3'] / np.prod(spans)
    return dict(shape=shape, samples=len(points), sampled=len(points) < row['voxel_count'],
                xyz_mm=(np.array(bounds['max'])-bounds['min']).round(5).tolist(),
                principal_span_mm=spans.round(5).tolist(), sigma_mm=sigma.round(5).tolist(),
                linearity=round(float(linear), 4), planarity=round(float(planar), 4),
                scattering=round(float(bulk), 4), box_fill_estimate=round(float(fill), 4),
                sparse=bool(fill < .12), principal_axes=axes.T.round(6).tolist(),
                long_axis=axes[:, 0].round(6).tolist() if len(points)>=6 and width < .8*length else None,
                short_axis=axes[:, 2].round(6).tolist() if len(points)>=6 and thickness < .8*width else None)


def angle(a, b):
    cosine = abs(np.dot(a, b)) / (np.linalg.norm(a)*np.linalg.norm(b))
    return round(math.degrees(math.acos(min(1., cosine))), 1)


def surface(row, points, faces, scale):
    """Probe a candidate, never assert ownership. Curved surfaces can have changing normals."""
    from build123d import Vertex
    index = row['candidate_faces'][0]['index']
    face = faces[index-1]
    info = dict(candidate=index)
    try:
        def local(point):
            v = Vertex(*(np.asarray(point)/scale))
            on_face, _ = face.closest_points(v)
            return on_face, np.asarray(tuple(face.normal_at(on_face)))
        pos, normal = local(row['focus_mm'])
        info['focus_normal'] = normal.round(6).tolist()
        if row['candidate_faces'][0]['type'] != 'PLANE':
            probes = points[np.linspace(0, len(points)-1, min(len(points), 5), dtype=int)]
            info['normal_variation_deg'] = max(angle(normal, local(x)[1]) for x in probes)
        edges = face.edges()
        if edges:
            nearest = min(edges, key=lambda e: e.distance_to(pos))
            info['boundary_distance_mm'] = round(nearest.distance_to(pos)*scale, 4)
            on_edge, _ = nearest.closest_points(Vertex(*tuple(pos)))
            info['boundary_tangent'] = np.asarray(tuple(nearest.tangent_at(on_edge))).round(6).tolist()
    except Exception as error:
        # A singular normal or degenerate edge must never invalidate stock measurements.
        info['incomplete_probe'] = type(error).__name__
    return info


def alignments(shape, regions):
    vectors = {k: v for k, v in shape.get('surface', {}).items() if k in ('focus_normal', 'boundary_tangent')}
    for key in ('cutter_axis', 'feed_direction', 'previous_pass_direction'):
        supplied = [r[key] for r in regions if r.get(key)]
        if supplied and all(angle(supplied[0], v) <= 1 for v in supplied):
            vectors[key] = supplied[0]
    return {axis: {key: angle(shape[axis], v) for key, v in vectors.items()}
            for axis in ('long_axis', 'short_axis') if shape[axis] and vectors}


def depth(row):
    return row['details'].get('target_distance_sample_mm', {}).get('p95', 0)


def similar(a, b):
    # Compare against a fixed representative, never chain weak matches.
    if any(a[k] != b[k] for k in ('kind', 'priority', 'functional', 'related_regions', 'planned_operation_ids')):
        return False
    if a['priority'] == 'accepted' or not a['candidate_faces'] or not b['candidate_faces']:
        return False
    if a['candidate_faces'][0]['index'] != b['candidate_faces'][0]['index']:
        return False
    x, y = a['spread'], b['spread']
    if x['shape'] == 'unresolved' or x['shape'] != y['shape'] or x['sparse'] != y['sparse']:
        return False
    u, v = x.get('surface', {}).get('focus_normal'), y.get('surface', {}).get('focus_normal')
    if u and v and x['shape']=='sheet' and angle(u, v) > 15:
        return False
    if a['kind'] == 'blocked_passage' and a['details'].get('label') != b['details'].get('label'):
        return False
    for axis in ('long_axis', 'short_axis'):
        u, v = x[axis], y[axis]
        if bool(u) != bool(v) or (u and angle(u, v) > 12):
            return False
    for u, v in zip(x['principal_span_mm']+[depth(a), a['volume_mm3']],
                    y['principal_span_mm']+[depth(b), b['volume_mm3']]):
        if min(u, v) < .7*max(u, v):
            return False
    return True


def prioritize(report):
    rows = report['findings']
    volumes = sorted(r['volume_mm3'] for r in rows if r['kind']=='excess_core' and r['priority']!='accepted')
    p90 = volumes[math.ceil(.9*len(volumes))-1] if volumes else None
    groups = []
    for row in rows:
        group = next((g for g in groups if similar(g[0], row)), None)
        if group is None:
            groups.append([row])
        else:
            group.append(row)
    inspect, required, families = [], [], []
    for group in groups:
        for r in group:
            why = []
            if r['priority']=='blocker' or r['kind'] in ('missing_core', 'edge_loss'):
                why.append(r['kind'])
            if r['functional']:
                why.append('functional')
            if r['kind']=='excess_core' and r['priority']!='accepted':
                if r['volume_mm3'] >= p90:
                    why.append('volume_p90')
                s = r['spread']
                length, width, _ = s['principal_span_mm']
                if s['shape'] == 'ridge' and length >= max(15*width, 30*report['pitch_mm']):
                    why.append('long_ridge')
                if s['shape'] == 'ring' and any(f['type']=='CYLINDER' for f in r['candidate_faces']):
                    why.append('possible_bore_ring')
                if depth(r) >= 3*max(report['screen_mm'], report['pitch_mm']):
                    why.append('deep_excess')
            if why:
                required.append(r['id'])
            if len(group) >= 3:
                why.append('repeated')
            r['review'] = dict(reasons=why)
        candidates = [r for r in group if r['review']['reasons']]
        if not candidates:
            continue
        lead = max(candidates, key=lambda r: (depth(r), r['volume_mm3']))
        inspect.append(lead['id'])
        for r in group:
            r['review']['representative'] = lead['id']
        if len(group)>1:
            families.append(dict(representative=lead['id'], members=[r['id'] for r in group]))
    # A starting set of sections, independent of the obligation to account for every risk.
    first = {}
    for row in rows:
        if row['id'] not in inspect:
            continue
        category = 'functional' if row['functional'] and row['priority'] != 'blocker' else row['kind']
        score = (row['details'].get('blocked_mm', 0), row['volume_mm3'], depth(row))
        if category not in first or score > first[category][0]:
            first[category] = (score, row['id'])
    lead_ids = [first[k][1] for k in ('extra_connection', 'blocked_passage', 'functional',
                'missing_core', 'edge_loss', 'excess_core', 'shallow_missing', 'shallow_excess') if k in first][:6]
    remainder = [r for r in rows if r['kind']=='excess_core' and r['priority']!='accepted'
                 and 'representative' not in r['review']]
    largest = max(remainder, key=lambda r: r['volume_mm3'], default=None)
    totals = dict(eligible_mm3=round(sum(volumes), 6), summary_mm3=round(sum(r['volume_mm3'] for r in remainder), 6),
                  largest_summary_id=largest['id'] if largest else None)
    return dict(version=1, excess_p90_mm3=p90, eligible_excess=len(volumes), excess_core_volume=totals, required_ids=required,
                inspect_ids=lead_ids, representative_ids=inspect, families=families, summary_ids=[r['id'] for r in rows if 'representative' not in r['review']],
                preview_count=report['additional_findings'])
