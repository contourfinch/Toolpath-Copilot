"""Functional checks on a native lattice. Never infer a release cut from an ROI mask."""
from collections import defaultdict
import numpy as np
from scipy import ndimage as ndi

from .geometry import checked_bounds
from .stock_voxelization import Lattice, box_mask, roi_crop, transform_points


def tab_cells(grid, transform, tabs, target):
    union = np.zeros(grid.shape,bool)
    boxes = []
    for tab in tabs:
        bounds = tab['bounds_mm']
        lower,upper = checked_bounds(bounds)
        lo,hi = roi_crop(grid,transform,bounds)
        sl = tuple(map(slice,lo,hi))
        local = Lattice(grid.low+lo*grid.pitch,grid.pitch,tuple(hi-lo))
        mask = box_mask(local,transform,bounds) & ~target[sl]
        if not mask.any() or (union[sl]&mask).any():
            raise ValueError('Tab boxes must be distinct and contain cells outside the original target')
        union[sl] |= mask
        axis = 'xyz'.index(tab['axis'])
        tip = upper[axis] if tab['side']==1 else lower[axis]
        boxes.append((sl,mask,axis,tip,tab['side']))
    return union,boxes


def release(grid, transform, target, stock, tabs, cropped):
    return assess_stock(grid,transform,target,stock,tabs,cropped)[0]


def assess_stock(grid, transform, target, stock, tabs, cropped):
    # The geometry score never changes the release decision or its evidence.
    if cropped:
        return ({'status':'unavailable_cropped'},None,[],None),None
    union,boxes = tab_cells(grid,transform,tabs,target)
    cut = stock & ~union
    components,total = ndi.label(cut)
    part_ids = np.unique(components[target & stock])
    part_ids = part_ids[part_ids!=0]
    checks = []
    anchors = set()
    tip_groups = []
    for i,(sl,mask,axis,tip,sign) in enumerate(boxes,1):
        inside = stock[sl]&mask
        local,_ = ndi.label(inside)
        at_root = np.unique(local[ndi.binary_dilation(target[sl]&stock[sl])])
        route = np.isin(local,at_root[at_root!=0])
        coords = np.argwhere(ndi.binary_dilation(route)&cut[sl])
        voxels = coords+np.array([s.start for s in sl])
        tip_dist = sign*(transform_points(grid.low+(voxels+.5)*grid.pitch,transform)[:,axis]-tip)
        tips = tuple(coords[tip_dist>0].T)
        ids = set(map(int,components[sl][tips][~target[sl][tips]]))
        anchors.update(ids)
        tip_groups.append(ids)
        checks.append(dict(index=i,root_to_tip=bool(ids),still_attached=bool(ids.intersection(part_ids))))
    connected = bool(anchors.intersection(part_ids))
    # A separate, unplanned bridge may join a different waste component.
    # Treat contact with the perimeter outside the CAD envelope as additional evidence.
    occupied = ndi.find_objects(target,max_label=1)[0]
    outside = cut.copy()
    outside[occupied] = False
    # A thin surface skin beyond a CAD extreme is not proof of waste.
    # Require stock that reaches the blank perimeter beyond the part.
    perimeter = np.zeros_like(outside)
    for k in range(3):
        for end in (0,-1):
            np.moveaxis(perimeter,k,0)[end] = True
    outside &= perimeter
    del perimeter
    exterior = set(map(int,np.unique(components[outside])))
    touches = bool(exterior.intersection(part_ids))
    trapped = connected or touches
    for row,ids in zip(checks,tip_groups):
        row['reaches_blank_edge'] = bool(ids & exterior)
    clear = []
    if len(part_ids)==1 and not trapped:
        part = components==part_ids[0]
        waste = cut & ~part
        for axis in range(3):
            for side in (-1,1):
                a = np.moveaxis(part,axis,-1)
                b = np.moveaxis(waste,axis,-1)
                if side<0:
                    a,b = a[...,::-1],b[...,::-1]
                if not np.any(a.any(-1)&b.any(-1)&(a.argmax(-1)<a.shape[-1]-1-b[...,::-1].argmax(-1))):
                    clear.append((transform[:3,axis]*side).round(6).tolist())
    status = ('unplanned_connection' if trapped else 'target_split_or_missing' if len(part_ids)!=1
              else 'broken_tab' if not all(c['root_to_tip'] for c in checks)
              else 'waste_anchor_unverified' if not all(c['reaches_blank_edge'] for c in checks)
              else 'no_straight_exit' if not clear else 'released_on_grid')
    if not tabs:
        status = 'no_tabs_supplied'
    info = dict(status=status,tab_checks=checks,remaining_components=int(total),
                target_components=len(part_ids),straight_exit_vectors_source=clear,
                joined_to_tip_waste=connected,joined_beyond_target_bounds=touches)
    detached = np.isin(components,list(exterior)) if status=='released_on_grid' else None
    # Include every target-bearing fragment. Never drop a damaged piece by
    # taking only the largest connected component, or use ROI as a cut.
    keep = np.zeros(total+1,bool)
    keep[part_ids] = True
    part_excess = keep[components] & ~target
    del components
    if trapped:
        remove_outer_waste(part_excess, target, outside)
    contacts = []
    if trapped:
        outside &= ~target
        # Find where excess connected to exterior stock meets the intended part.
        labels,n = ndi.label(cut & ~target)
        group = np.bincount(labels[outside],minlength=n+1)>0
        group[0] = False
        joint = group[labels]&ndi.binary_dilation(target&stock)
        del labels
        if joint.any():
            groups,_ = ndi.label(ndi.maximum_filter(joint,size=3))
            coords = np.argwhere(joint)
            tag = groups[tuple(coords.T)]
            for j in np.argsort(-np.bincount(tag)[1:])[:6]+1:
                if np.any(tag==j):
                    contacts.append(coords[tag==j])
    return (info,union if tabs else None,contacts,detached),part_excess


def remove_outer_waste(excess, target, perimeter):
    """Estimate only. Preserve holes and pockets within the filled CAD silhouettes.

    Keep a one-cell guard so a skin against CAD still counts. Only remove
    excess reachable from the blank edge without passing through this guard.
    """
    guard = np.ones_like(target)
    for axis in range(3):
        silhouette = ndi.binary_fill_holes(target.any(axis=axis))
        padded = ndi.binary_dilation(silhouette,structure=np.ones((3,3),bool))
        guard &= np.expand_dims(padded,axis)
    labels,n = ndi.label(excess & ~guard)
    del guard
    outer = np.zeros(n+1,bool)
    outer[labels[perimeter]] = True
    outer[0] = False
    excess[outer[labels]] = False


def part_metrics(target, stock, excluded, part_excess, pitch, info):
    result = dict(finished_part_iou=None,finished_part_excess_mm3=None,
                  scoped_waste_mm3=None,part_outside_scope_mm3=None,
                  finished_part_basis='unavailable',release_status=info['status'])
    if part_excess is None:
        return result
    attached = info['joined_to_tip_waste'] or info['joined_beyond_target_bounds']
    basis = 'estimated' if attached else 'connected_components'
    volume = pitch**3
    count = np.count_nonzero(part_excess)
    result.update(finished_part_basis=basis,
                  finished_part_iou=np.count_nonzero(stock & target)/(np.count_nonzero(target)+count),
                  finished_part_excess_mm3=count*volume,
                  scoped_waste_mm3=np.count_nonzero(stock & ~target & ~excluded & ~part_excess)*volume,
                  part_outside_scope_mm3=np.count_nonzero(part_excess & excluded)*volume)
    return result


def through_axes(faces, scale):
    """Propose coaxial corridors. The target occupancy test rejects blind or stepped solids."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.TopAbs import TopAbs_REVERSED
    groups = defaultdict(list)
    for i,face in enumerate(faces,1):
        if face.geom_type.name!='CYLINDER' or face.wrapped.Orientation()!=TopAbs_REVERSED:
            continue
        surface = BRepAdaptor_Surface(face.wrapped)
        cylinder = surface.Cylinder()
        vector = np.array(cylinder.Axis().Direction().Coord())
        axis = int(abs(vector).argmax())
        if abs(vector[axis])<1-1e-8:
            continue
        center = np.delete(np.array(cylinder.Location().Coord())*scale,axis)
        groups[(axis,*center.round(5))].append((float(cylinder.Radius()*scale),i,surface.LastUParameter()-surface.FirstUParameter()))
    for (axis,x,y),items in groups.items():
        radius = min(items)[0]
        # Reject isolated fillets. A pair of half-faces or a full bore wraps 2 pi.
        if sum(angle for r,i,angle in items if abs(r-radius)<1e-5)<2*np.pi-1e-5:
            continue
        yield dict(axis='xyz'[axis],center_mm=[float(x),float(y)],diameter_mm=radius*2,
                   label='Cylindrical passage',face_ids=[i for r,i,angle in items if abs(r-radius)<1e-5])


def passage_checks(grid,transform,target,stock,queries,automatic):
    rotation = transform[:3,:3]
    results = []
    if not np.allclose(abs(rotation).max(axis=0),1,atol=1e-7,rtol=0):
        if queries:
            raise ValueError('Passage disks require cardinal source-to-grid alignment')
        return results,{'unavailable':'non-cardinal final grid'}
    stats = dict(tested=0,cad_obstructed=0,undersampled=0)
    checked = set()
    for q in [*queries,*automatic]:
        source_axis = 'xyz'.index(q['axis'])
        axis = int(abs(rotation[source_axis]).argmax())
        other = [k for k in range(3) if k!=axis]
        radius = q['diameter_mm']/2
        ranges = []
        for j,c in zip([k for k in range(3) if k!=source_axis],q['center_mm']):
            k = int(abs(rotation[j]).argmax())
            ranges.append((k,rotation[j,k]*grid.centres(k)+transform[j,3]-c))
        _,u = next(x for x in ranges if x[0]==other[0])
        _,v = next(x for x in ranges if x[0]==other[1])
        radial2 = u[:,None]**2+v**2
        a,b = np.nonzero(radial2<max(0,radius-1e-5)**2)
        if 'face_ids' not in q and any(min(-vec.min(),vec.max())+grid.pitch/2 < radius-1e-5 for vec in (u,v)):
            raise ValueError('Passage disk extends outside the recorded blank')
        along = rotation[source_axis,axis]*grid.centres(axis)+transform[source_axis,3]
        rows = np.arange(len(along))
        if 'interval_mm' in q:
            start,end = q['interval_mm']
            if start>=end or start<along.min()-grid.pitch/2-1e-5 or end>along.max()+grid.pitch/2+1e-5:
                raise ValueError('Invalid passage interval')
            rows = rows[(along>=start)&(along<=end)]
        elif 'face_ids' in q:
            # Outer stock past the ends of the modeled wall cannot seal a bore.
            # Bound automatic probes by the axial span of adjacent CAD material.
            ru,rv = np.nonzero((radial2>=radius**2)&(radial2<(radius+2*grid.pitch)**2))
            if len(ru)*len(rows)>12000000:
                stats['undersampled']+=1
                continue
            rim = np.flatnonzero(np.moveaxis(target,axis,-1)[ru,rv].any(axis=0))
            rows = rows[rim[0]:rim[-1]+1] if len(rim) else rows[:0]
        if len(a)<4 or len(rows)<1 or len(a)*len(rows)>12000000:
            stats['undersampled']+=1
            if 'face_ids' not in q:
                raise ValueError('Explicit passage is outside the sampling budget or unresolved at this pitch')
            continue
        # Only flag an obstruction if the complete sampled disk should be open.
        if np.moveaxis(target,axis,-1)[a[:,None],b[:,None],rows].any():
            stats['cad_obstructed']+=1
            if 'face_ids' not in q:
                raise ValueError('Requested passage crosses target material. Check diameter and interval.')
            continue
        stats['tested']+=1
        solid = np.moveaxis(stock,axis,-1)[a[:,None],b[:,None],rows]
        blocked = solid.all(axis=0)
        for sl, in ndi.find_objects(ndi.label(blocked)[0]):
            indices = rows[sl]
            key = (axis,*np.round(q['center_mm'],5),round(radius,5),int(indices[0]),int(indices[-1]))
            if key in checked:
                continue
            checked.add(key)
            pts = np.empty((len(indices)*len(a),3),dtype='int32')
            pts[:,axis] = np.repeat(indices,len(a))
            pts[:,other[0]],pts[:,other[1]] = np.tile(a,len(indices)),np.tile(b,len(indices))
            results.append((dict(**q,solid_planes=len(indices),centers_per_disk=len(a),
                                 blocked_mm=round(len(indices)*grid.pitch,5)),pts))
    return results,stats
