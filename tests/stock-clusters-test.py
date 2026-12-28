"""Offline regression tests for tabs, release, openings and ranked volume errors."""
from pathlib import Path
import sys
import unittest
import tempfile
import hashlib
import numpy as np
from build123d import Box, Sphere, Cylinder, export_step

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_checks import assess_stock, part_metrics, release, through_axes, passage_checks
from makera_planning.stock_clusters import segment, split_necks
from makera_planning.cluster_triage import enrich, measure
from makera_planning.stock_voxelization import Lattice
from makera_planning.tab_access import Access
from makera_planning.retention import propose_retention, make_candidate


class Review(unittest.TestCase):
    def test_orientation(self):
        points = np.column_stack([np.arange(20), np.arange(20), np.zeros(20)])
        row = dict(voxel_count=20, volume_mm3=.02, bounds_mm=dict(min=[0]*3, max=[2,2,.1]))
        ridge = measure(points/10, row, .1, np.eye(3))
        self.assertEqual(ridge['shape'], 'ridge')
        self.assertAlmostEqual(abs(ridge['long_axis'][0]), 2**-.5, places=5)
        self.assertLess(ridge['principal_span_mm'][1], .15)
        self.assertIsNone(measure(points[:1], row, .1, np.eye(3))['long_axis'])
        theta = np.linspace(0, 2*np.pi, 40, endpoint=False)
        ring = measure(np.column_stack([np.cos(theta), np.sin(theta), theta*0]), row, .1, np.eye(3))
        self.assertEqual(ring['shape'], 'ring')
        self.assertIsNone(ring['long_axis'])

    def test_selection(self):
        regions = [dict(label='seal',functional=True,cutter_axis=[0,0,1],feed_direction=[1,0,0])]
        report = dict(pitch_mm=.1,screen_mm=.2,provenance=dict(engine_to_source_column_major=np.eye(4).ravel()),
                      findings=[],options=dict(regions=regions),additional_findings=1)
        samples = {}
        def add(kind, volume, face, label=None, priority='investigate'):
            key = 'C%03d'%(len(samples)+1)
            samples[key] = np.column_stack([np.arange(10)/10, np.zeros((10,2))])
            report['findings'].append(dict(id=key,priority=priority,kind=kind,volume_mm3=volume,
                planned_operation_ids=[],voxel_count=10,bounds_mm=dict(min=[0]*3,max=[1,.1,.1]),
                related_regions=[label] if label else [],candidate_faces=[dict(index=face,type='PLANE')],
                details=dict(target_distance_sample_mm=dict(p95=.3,maximum=.35))))
            return key
        ids = [add('excess_core',v,i) for i,v in enumerate([1,2,3,4,5,6,7,8,9,9],1)]
        accepted = add('excess_core',100,1,priority='accepted')
        seal = add('shallow_missing',.01,2,'seal')
        for k in ('blocked_passage','extra_connection','edge_loss','missing_core'):
            add(k,.001,8,priority='blocker' if k in ('blocked_passage','extra_connection') else 'high')
        family = [add('shallow_missing',.01,17) for _ in range(3)]
        enrich(report,samples,previews=[dict(id='V001',kind='edge_loss',priority='investigate')])
        q = report['triage']
        self.assertEqual(q['preview_risks'],['V001'])
        self.assertEqual(q['excess_p90_mm3'],9)
        self.assertEqual(q['required_ids'],ids[-2:]+[seal,'C013','C014','C015','C016'])
        self.assertIn(accepted,q['summary_ids'])
        self.assertEqual(q['families'][0]['members'],family)
        self.assertLessEqual(len(q['inspect_ids']),6)
        self.assertEqual(report['findings'][11]['spread']['alignment']['long_axis'],
                         dict(cutter_axis=90,feed_direction=0))


class Placement(unittest.TestCase):
    def setUp(self):
        self.c = dict(width_mm=2,height_mm=2,extension_mm=3,count=2,
                      root_overlap_mm=1,min_root_area_mm2=2,tangent_samples=5,height_samples=3)
        self.lo = np.array([-12.,-12.,-12.])

    def test_sphere_and_flat_wall(self):
        for part in [Sphere(7),Box(14,14,14)]:
            reach = Access(part,self.lo,-self.lo,dict(constraints=self.c))
            a,b = [make_candidate(reach,0,1,7,0,h,self.c) for h in (0,-5)]
            self.assertEqual(reach.group_loss([a]),0)
            if isinstance(part,Sphere):
                self.assertGreater(reach.group_loss([b]),0)
            else:
                self.assertEqual(reach.group_loss([b]),0)

    def test_cardinal_candidates_and_exact_solid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export_step(Box(8,6,4),root/'part.step')
            req = dict(model_file='part.step',model_sha256=hashlib.sha256((root/'part.step').read_bytes()).hexdigest(),
                       stock_bounds_mm=dict(min=self.lo.tolist(),max=(-self.lo).tolist()),units='mm',
                       constraints=dict(self.c,directions=['+z','-z']))
            r = propose_retention(req,root/'tabs',root)
            self.assertTrue(r['cam_ready'])
            self.assertTrue(Path(r['artifacts']['access_preview']).is_file())
            self.assertEqual({(t['axis'],t['side']) for t in r['selected']},{('z',1),('z',-1)})
            self.assertEqual(r['artifacts']['reference_mode'],'fused_solid')

    def test_recessed_tip_without_route_to_waste(self):
        pocket = Box(16,16,12)-Box(10,10,12).translate((0,0,4))
        access = Access(pocket,self.lo,-self.lo,dict(constraints=self.c))
        t = make_candidate(access,2,1,6,0,0,self.c)
        self.assertFalse(access.exterior_tip(t))

    def test_local_access_matches_combined_and_finite_cutter(self):
        for tools in [[dict(direction=d,diameter_mm=1,reach_mm=22) for d in ['+x','-z','+z']],
                      [dict(direction='+z',diameter_mm=2)]]:
            access = Access(Sphere(7),self.lo,-self.lo,dict(constraints=self.c,approaches=tools))
            for axis,sign in [(0,1),(1,-1),(2,1)]:
                t = make_candidate(access,axis,sign,sign*7,0,-4,self.c)
                access.evaluate(t,t['_surface'],sign*7)
                self.assertAlmostEqual(access.group_loss([t]),t['blocked_mm3'],places=4)


class Stock(unittest.TestCase):
    def setUp(self):
        self.g = Lattice(np.zeros(3),1.,(20,18,16))
        self.t = np.zeros(self.g.shape,bool)
        self.t[4:10,5:14,3:13] = True
        self.s = self.t.copy()
        self.s[14:,:,:] = True
        self.s[10:14,7:9,6:9] = True
        self.tabs = [dict(axis='x',side=1,bounds_mm=dict(min=[9,7,6],max=[14,9,9]))]

    def test_virtual_cut_including_unplanned_connection(self):
        def check():
            return release(self.g,np.eye(4),self.t,self.s,self.tabs,None)[0]
        self.assertEqual(check()['status'],'released_on_grid')
        _,_,_,waste = release(self.g,np.eye(4),self.t,self.s,self.tabs,None)
        self.assertTrue(waste[15,5,4])
        self.assertFalse(waste[self.t].any())
        self.assertNotIn([1.,0.,0.],check()['straight_exit_vectors_source'])
        self.s[10:14,11:13,4] = True
        self.assertEqual(check()['status'],'unplanned_connection')
        self.assertTrue(check()['tab_checks'][0]['root_to_tip'])
        self.s[10:14,:,:] = False
        self.assertEqual(check()['status'],'broken_tab')
        self.assertEqual(release(self.g,np.eye(4),self.t,self.s,self.tabs,True)[0]['status'],'unavailable_cropped')
        with self.assertRaisesRegex(ValueError,'distinct'):
            release(self.g,np.eye(4),self.t,self.s,self.tabs*2,None)

    def scores(self, excluded=None, cropped=False):
        result, excess = assess_stock(self.g,np.eye(4),self.t,self.s,self.tabs,cropped)
        if excluded is None:
            excluded = result[1] if result[1] is not None else np.zeros_like(self.t)
        return part_metrics(self.t,self.s,excluded,excess,1.,result[0])

    def test_part_only_excludes_detached_stock_and_planned_tabs(self):
        r=self.scores()
        self.assertEqual(r['release_status'],'released_on_grid')
        self.assertEqual(r['finished_part_iou'],1)
        self.assertEqual(r['scoped_waste_mm3'],6*18*16)
        self.s[3,8,7]=True
        self.s[5,8,7]=False
        excluded=~self.t
        r=self.scores(excluded)
        self.assertEqual(r['part_outside_scope_mm3'],1)
        self.assertEqual(r['finished_part_excess_mm3'],1)
        self.assertAlmostEqual(r['finished_part_iou'],539/541)
        self.assertIsNone(self.scores(cropped=True)['finished_part_iou'])

    def test_trapped_estimate_keeps_bore_and_contact_skin(self):
        self.s[10:14,11:13,4]=True
        self.t[4:10,11,4]=False
        r=self.scores()
        self.assertEqual(r['release_status'],'unplanned_connection')
        self.assertEqual(r['finished_part_basis'],'estimated')
        self.assertEqual(r['finished_part_excess_mm3'],8)
        self.assertGreater(r['scoped_waste_mm3'],0)
        self.assertEqual(self.scores(~self.t)['finished_part_iou'],r['finished_part_iou'])

    def test_disks_and_invalid_blind_hole(self):
        q = dict(axis='x',center_mm=[7,8],diameter_mm=2,interval_mm=[4,10],label='passage')
        with self.assertRaisesRegex(ValueError,'crosses target'):
            passage_checks(self.g,np.eye(4),self.t,self.s,[q],[])
        self.t[:,6:8,7:9] = False
        self.s[4:9,6:8,7:9] = False
        groups,stats = passage_checks(self.g,np.eye(4),self.t,self.s,[q],[])
        self.assertEqual(stats['tested'],1)
        self.assertEqual(groups[0][0]['blocked_mm'],1.)
        self.s[9,6:8,7:9] = False
        self.assertFalse(passage_checks(self.g,np.eye(4),self.t,self.s,[q],[])[0])
        bored = Box(10,10,5)-Cylinder(1,8)
        self.assertEqual(list(through_axes(bored.faces(),1))[0]['axis'],'z')

    def test_gouge_and_shallow_sheet(self):
        s = self.t.copy()
        s[4:8,7:11,6:10] = False
        info,groups = segment(self.t&~s,self.t,s,1.,'missing',1.,{})
        self.assertEqual(groups[0][0],'missing_core')
        self.assertGreater(info['max_depth_in_target_mm'],1)
        s = self.t.copy()
        s[4,:,:] = False
        info,groups = segment(self.t&~s,self.t,s,1.,'missing',1.,{})
        self.assertEqual(info['core_voxels'],0)
        self.assertEqual(groups[0][0],'shallow_missing')

    def test_watershed_keeps_the_neck_volume(self):
        lobes = np.zeros((20,10,10),bool)
        lobes[1:8,1:8,1:8] = lobes[12:19,1:8,1:8] = True
        lobes[8:12,4,4] = True
        points = np.argwhere(lobes)
        parts = split_necks(points,.1,.25)
        self.assertEqual(len(parts),2)
        self.assertTrue(all(len(item)>=7**3 for item in parts))
        self.assertEqual(sum(map(len,parts)),len(points))

    def test_thin_connectors_split_excess(self):
        self.s[10:,:,:] = False
        self.s[10:13,5:7,5:7] = True
        self.s[10:13,11:13,5:7] = True
        self.s[10,7:11,5:7] = True
        info,groups = segment(self.s&~self.t,self.t,self.s,1.,'excess',1.,{})
        self.assertEqual(info['components'],1)
        self.assertEqual(info['excess_core_components'],2)
        self.assertEqual(len(groups),2)


if __name__=='__main__':
    unittest.main()
