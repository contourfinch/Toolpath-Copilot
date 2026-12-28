"""Cardinal cutter access and group selection for tabs on a scaled STEP solid."""
import math
import numpy as np
from scipy import ndimage as ndi

from .geometry import checked_bounds, overlap_bounds
from .stock_voxelization import Lattice, voxelize_solids

DIRECTIONS = ('+x', '-x', '+y', '-y', '+z', '-z')


class Access:
    """Screen newly unreachable space, with the same cutter before and after tabs."""

    def __init__(self, model, low, high, request):
        c = request['constraints']
        size = high-low
        pitch = max(min(.25, min(c['width_mm'], c['height_mm'], c['root_overlap_mm'])/4),
                    max(size)/512, (np.prod(size)/6000000)**(1/3))
        if min(c['width_mm'], c['height_mm'], c['extension_mm']) < pitch*2:
            raise ValueError('Tab too small for planning lattice. Use a closer stock envelope or a modeled reference.')
        shape = np.ceil(size/pitch).astype(int)
        self.grid = Lattice((high+low-shape*pitch)/2, float(pitch), tuple(shape))
        vs, fs = model.tessellate(min(.025, pitch/5))
        mesh = (np.array([list(v) for v in vs]), np.asarray(fs), model.volume)
        self.target = voxelize_solids([mesh], self.grid, np.eye(4))
        self.approaches = request.get('approaches', [{'direction':s} for s in ('+z','-z')])
        if not 1 <= len(self.approaches) <= 12:
            raise ValueError('Supply 1 to 12 cutting approaches')
        self.tools = [Tool(a, self.grid, self.target) for a in self.approaches]
        self.baseline = self.reachable([])
        self.low, self.high = low, high
        self.center = (low+high)/2
        self.extent = size

    def box(self, tab):
        lo, hi = checked_bounds(tab['bounds_mm'])
        start, stop = np.ceil((np.array([lo,hi])-self.grid.low)/self.grid.pitch-.5).astype(int)
        return tuple(slice(max(0,a),min(b,n)) for a,b,n in zip(start,stop,self.grid.shape))

    def exterior_tip(self,tab):
        # A beam terminating at a pocket floor cannot rely on the pocket contents
        # as waste. Require an open transverse route from the tip to a blank edge.
        box = list(self.box(tab))
        axis = 'xyz'.index(tab['axis'])
        tip = box[axis].stop if tab['side']>0 else box[axis].start-1
        if not 0<=tip<self.grid.shape[axis]:
            return False
        end = [*box]
        end[axis] = slice(tip,tip+1)
        if self.target[tuple(end)].any():
            return False
        for other in range(3):
            if other==axis:
                continue
            for interval in (slice(0,box[other].stop),slice(box[other].start,None)):
                ray = [*end]
                ray[other] = interval
                if not self.target[tuple(ray)].any():
                    return True
        return False

    def reachable(self, boxes):
        result = np.zeros(self.grid.shape, bool)
        for tool in self.tools:
            tool.add_reachable(result, boxes)
        return result

    def group_obstruction(self, group):
        boxes = [self.box(t) for t in group]
        lost = self.baseline & ~self.reachable(boxes)
        for box in boxes:
            lost[box] = False
        return lost

    def group_loss(self, group):
        return float(self.group_obstruction(group).sum()*self.grid.pitch**3)

    def evaluate(self, tab, surface, outer):
        box = self.box(tab)
        axis = 'xyz'.index(tab['axis'])
        pitch = self.grid.pitch
        # The projection of a tab can affect only its own columns plus a cutter diameter.
        blocked = []
        for tool in self.tools:
            area, mask = tool.lost_columns(box)
            if mask.any():
                blocked.append(tuple(a+b.start for a,b in zip(np.nonzero(mask),area)))
        lost = 0
        if blocked:
            ids = np.unique(np.concatenate([np.ravel_multi_index(k,self.grid.shape) for k in blocked]))
            pos = np.unravel_index(ids,self.grid.shape)
            mask = ~np.logical_and.reduce([(x>=s.start)&(x<s.stop) for x,s in zip(pos,box)])
            for tool in self.tools:
                mask &= ~tool.still_reachable(pos,box)
            lost = int(mask.sum())
        vol = lost*pitch**3
        area = tab['width_mm']*tab['height_mm']
        span = tab['span_mm']
        flat = 1/(1+float(np.std(surface))/min(tab['width_mm'],tab['height_mm'])*4)
        exposure = 1/(1+abs(tab['root_entry_mm']-outer)/span)
        # Count open transverse approaches near the root for later dressing.
        root = np.array([int((s.start+s.stop-1)/2) for s in box])
        root[axis] = int(round((tab['root_entry_mm']-self.grid.low[axis])/pitch-.5))+tab['side']
        clearance = exit_clearance(self.target,root,axis,box)
        # A tab pointing straight at the spindle also masks its own contact surface.
        transverse = sum(tool.axis!=axis for tool in self.tools)/len(self.tools)
        tab.update(blocked_mm3=round(vol,5),clear_sides=clearance,axial_only=not transverse,
                   factors=dict(access=1/(1+vol/(area*span)),cleanup=clearance/4*transverse,
                                flatness=flat,exposure=exposure,short_span=min(1.,math.sqrt(area)/span)))
        score(tab)


def exit_clearance(target, root, axis, box):
    clear = 0
    for other in range(3):
        if other == axis:
            continue
        for sign in (-1,1):
            ray = list(box)
            ray[axis] = slice(max(0,root[axis]-1),root[axis]+2)
            ray[other] = slice(0,box[other].start) if sign<0 else slice(box[other].stop,None)
            clear += int(not target[tuple(ray)].any())
    return clear


def score(tab):
    f = tab['factors']
    f['root'] = min(1.,tab['root_area_mm2']/(tab['width_mm']*tab['height_mm']))
    tab['score'] = float(.35*f['access']+.20*f['cleanup']+.15*f['root']+
                         .10*(f['flatness']+f['exposure']+f['short_span']))


class Tool:
    def __init__(self, spec, grid, target):
        d = spec['direction']
        if d not in DIRECTIONS:
            raise ValueError('Invalid approach direction')
        self.axis = 'xyz'.index(d[1])
        self.plus = d[0]=='+'
        self.n = grid.shape[self.axis]
        diameter = spec.get('diameter_mm',0)
        reach = spec.get('reach_mm',self.n*grid.pitch)
        if not math.isfinite(diameter) or diameter<0 or not math.isfinite(reach) or reach<=0:
            raise ValueError('Invalid cutter diameter or reach')
        self.reach = min(self.n,int(math.floor(reach/grid.pitch+1e-6)))
        # Maximum tip penetration at each cutter center. Closing the obstacle
        # height map with a disk allows contact anywhere on the flat cutter.
        a = np.moveaxis(target,self.axis,-1)
        if self.plus:
            a = a[...,::-1]
        self.raw = np.where(a.any(-1),a.argmax(-1),self.n).astype('int32')
        r = diameter/(2*grid.pitch)
        self.radius = int(math.floor(r))
        if self.radius>32:
            raise ValueError('Approach cutter radius exceeds 32 planning cells')
        x = np.arange(-self.radius,self.radius+1)
        self.disk = x[:,None]**2+x[None,:]**2 <= r*r+1e-8
        self.depth = self.sweep(self.raw)

    def sweep(self, a):
        if self.radius:
            a = ndi.minimum_filter(a,footprint=self.disk,mode='constant',cval=self.n)
            a = ndi.maximum_filter(a,footprint=self.disk,mode='constant',cval=0)
        return np.minimum(a,self.reach)

    def project(self, box):
        along = box[self.axis]
        return box[:self.axis]+box[self.axis+1:], self.n-along.stop if self.plus else along.start

    def add_reachable(self, result, boxes):
        depth = self.raw.copy()
        for box in boxes:
            roi, z = self.project(box)
            depth[roi] = np.minimum(depth[roi],z)
        page = np.moveaxis(result,self.axis,-1)
        if self.plus:
            page = page[...,::-1]
        page |= np.arange(self.n)<self.sweep(depth)[...,None]

    def modified(self,box):
        roi,z = self.project(box)
        # Include another diameter as a halo for the two disk filters.
        section = tuple(slice(max(0,x.start-4*self.radius),min(x.stop+4*self.radius,n))
                        for x,n in zip(roi,self.depth.shape))
        local = tuple(slice(x.start-y.start,x.stop-y.start) for x,y in zip(roi,section))
        a = self.raw[section].copy()
        a[local] = np.minimum(a[local],z)
        return roi,section,self.sweep(a)

    def lost_columns(self,box):
        roi,section,depth = self.modified(box)
        area = tuple(slice(max(0,x.start-2*self.radius),min(x.stop+2*self.radius,n))
                     for x,n in zip(roi,self.depth.shape))
        local = tuple(slice(x.start-y.start,x.stop-y.start) for x,y in zip(area,section))
        steps = np.arange(self.n)
        if self.plus:
            steps = steps[::-1]
        mask = (steps>=depth[local][...,None]) & (steps<self.depth[area][...,None])
        return area[:self.axis]+(slice(0,self.n),)+area[self.axis:],np.moveaxis(mask,-1,self.axis)

    def still_reachable(self,pos,box):
        plane = pos[:self.axis]+pos[self.axis+1:]
        roi,section,depth = self.modified(box)
        inside = np.logical_and.reduce([(x>=s.start-2*self.radius)&(x<s.stop+2*self.radius)
                                        for x,s in zip(plane,roi)])
        value = self.depth[plane]
        value[inside] = depth[tuple(x[inside]-s.start for x,s in zip(plane,section))]
        k = pos[self.axis]
        return (self.n-1-k if self.plus else k)<value


def choose_group(candidates, count, access):
    """Beam search over distinct spaced sets, followed by joint access checks."""
    if not candidates:
        return [], None
    centers = []
    for c in candidates:
        lo,hi = checked_bounds(c['bounds_mm'])
        center = (lo+hi)/2
        center['xyz'.index(c['axis'])] = c['root_plane_mm']
        centers.append((center-access.center)/access.extent)
    centers = np.array(centers)
    scores = np.array([c['score'] for c in candidates])
    distances = np.linalg.norm(centers[:,None]-centers,axis=-1)
    sides = [c['axis']+str(c['side']) for c in candidates]
    conflict = np.array([[overlap_bounds(c['bounds_mm'],d['bounds_mm']) for d in candidates] for c in candidates])
    def rank(ids):
        indexes = list(ids)
        spread = min((distances[i,j] for i in ids for j in ids if i<j),default=0.)
        balance = np.linalg.norm(centers[indexes].mean(axis=0))
        return float(scores[indexes].mean()+.17*spread-.12*balance+.09*len({sides[i] for i in ids})/len(ids))
    beam = [()]
    for _ in range(count):
        options = {tuple(sorted((*g,i))) for g in beam for i in range(len(candidates))
                   if all(not conflict[i,j] for j in g)}
        if not options:
            break
        beam = sorted(options,key=lambda g:(-rank(g),g))[:32]
    if not beam[0]:
        return [],None
    volume = sum(candidates[i]['width_mm']*candidates[i]['height_mm']*candidates[i]['span_mm'] for i in beam[0])
    def joint(ids):
        group = [candidates[i] for i in ids]
        loss = access.group_loss(group)
        return rank(ids)-.35*loss/(loss+volume),group,loss
    _,group,loss = max((joint(ids) for ids in beam[:8]),key=lambda row:row[0])
    return group,round(loss,5)


def access_preview(access, selected, path):
    """Show obstruction in all three views, including tabs along the Z axis."""
    from PIL import Image,ImageDraw,ImageFont
    lost = access.group_obstruction(selected)
    overlay = np.zeros_like(lost)
    for t in selected:
        overlay[access.box(t)] = True
    image = Image.new('RGB',(1260,550),'white')
    draw = ImageDraw.Draw(image)
    ink = '#193c51'
    font = ImageFont.load_default(size=17)
    volume = lost.sum()*access.grid.pitch**3
    draw.text((22,12),f'Tab access   /   {volume:.2f} cubic mm newly obstructed',fill=ink,font=ImageFont.load_default(size=24))
    palette = np.array([[244,248,250],[37,75,97],[244,177,57],[219,70,43]],np.uint8)
    for i,(u,v,w) in enumerate([(0,1,2),(0,2,1),(1,2,0)]):
        def project(mask):
            return mask.transpose(v,u,w)[::-1].any(-1)
        pixels = np.select([project(lost),project(overlay),project(access.target)],[3,2,1],0)
        tile = Image.fromarray(palette[pixels])
        zoom = min(390/tile.height,390/tile.width)
        tile = tile.resize((max(1,round(tile.width*zoom)),max(1,round(tile.height*zoom))),Image.Resampling.NEAREST)
        left = 20+i*415+(390-tile.width)//2
        top = 80+(390-tile.height)//2
        image.paste(tile,(left,top))
        draw.text((20+i*415,49),'XYZ'[u]+' / '+'XYZ'[v]+'   projection',font=font,fill=ink)
        for j,t in enumerate(selected,1):
            b = access.box(t)
            px = left+(b[u].start+b[u].stop)/2*zoom
            py = top+tile.height-(b[v].start+b[v].stop)/2*zoom
            draw.text((px,py),str(j),font=font,anchor='mm',fill='black',stroke_width=1,stroke_fill='white')
    for x,label,k in [(22,'Target',1),(144,'Tabs',2),(250,'New obstruction',3)]:
        draw.rectangle((x,496,x+16,512),fill=tuple(palette[k]))
        draw.text((x+22,493),label,fill=ink,font=font)
    desc = ', '.join(a['direction']+' '+(str(a['diameter_mm'])+' mm' if a.get('diameter_mm') else 'ray') for a in access.approaches)
    draw.text((450,493),f'Screen only  /  {access.grid.pitch:.3f} mm grid  /  '+desc,font=font,fill=ink)
    image.save(path)
