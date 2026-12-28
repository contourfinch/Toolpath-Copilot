import sys
from pathlib import Path
import numpy as np
sys.path.insert(0,str(Path.cwd()))
from makera_planning.native_stock import COLUMN_DTYPE
from makera_planning.stock_comparison import column_changes,estimate_contact
from makera_planning.stock_trials import differences,check_pair,new_plugs
from makera_planning.stock_voxelization import Lattice

grid=Lattice(np.zeros(3),1.,(10,10,10))
a=np.zeros(grid.shape,bool)
a[2:8,2:8,2:8]=True
b=a.copy()
b[4,4,4]=False
b[0,0,0]=True
a[2,2,2]=False
b[2,2,2]=True
target=a.copy()
target[2,2,2]=True
r,points=differences(grid,np.eye(4),a,b,target,np.zeros_like(a),1.)
assert (r['new_loss_mm3'],r['new_loss_deep_mm3'],r['recovered_mm3'],r['new_excess_mm3'])==(1,1,1,1)
assert np.allclose(points,[[4.5,4.5,4.5]])
item=dict(bounds={},pitch=1,pose=np.eye(4))
pair=(grid,np.eye(4),a,None,[item])
check_pair(pair,pair)
try:
    check_pair(pair,(*pair[:-1],[dict(item,pitch=2)]))
    raise AssertionError('Mismatched pitch accepted')
except ValueError:
    pass
plug=dict(axis='z',diameter_mm=2,center_mm=[2,2],index_min=[1,1,1],index_max=[3,3,3])
old=dict(blocked_intervals=[plug])
assert not new_plugs(old,old)
assert new_plugs(old,dict(blocked_intervals=[dict(plug,index_min=[1,1,0])]))
c=np.zeros((3,3),dtype=COLUMN_DTYPE)
c['count']=1
c['segments'][:,:,0,1]=3
d=c.copy()
d['segments'][1,1,0,1]=1
m=np.eye(4).ravel().tolist()
record=dict(engine_bounds_mm=dict(min=[0,0,0],max=[3,3,3]),meta=dict(pitch_mm=1),
            source_to_world_column_major=m,completion=dict(path_ids=['x']))
assert column_changes(c,d,record)['max_removed_column_mm']==2
frame=dict(source_to_world_column_major=m,world_stock_min_mm=[0,0,0],stock_mm=dict(length=3,width=3,height=3))
samples=dict(frame=frame,id='x',diameter=1,flute=3,ball=False,total=6,points=[[1.5,1.5,1],[1.5,1.5,4],[.5,.5,1]])
result=estimate_contact(c,d,record,samples)
assert result['likely_air_mm']==result['possible_cut_mm']==result['unresolved_mm']==2
