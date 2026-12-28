"""Regress premature undercuts, missing later cuts and invalid surface meshes."""
import unittest
import copy
import json
import tempfile
import sys
from pathlib import Path
from collections import Counter
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from setup_guide_access import StockGrid,cardinal_frame,project_height,surface_mesh,validate_access_stock,attach_access_stock


class AccessTests(unittest.TestCase):
    def test_tabbed_contour_holds_until_only_tabs_are_cut(self):
        from scipy import ndimage
        grid=StockGrid([-10,-10,-2],[10,10,2],.25)
        op={'id':'release','kind':'contour','regions':[{'kind':'rectangle','min':[-9,-9],'max':[9,9]}],
            'centerline_mm':[[-6,-6],[6,-6],[6,6],[-6,6],[-6,-6]],'cutter':{'shape':'flat','diameter_mm':2},
            'start_depth_mm':0,'end_depth_mm':4,
            'tabs':[{'center_mm':p,'width_mm':5,'height_mm':2} for p in [[0,-6],[6,0],[0,6],[-6,0]]]}
        plan={'steps':[{'id':'top','operation_ids':['release']}],
            'access_stock':{'bounds_mm':{'min':[-10,-10,-2],'max':[10,10,2]},'pitch_mm':.25,'results':[{'after_step':'top','operations':[op]}]}}
        validate_access_stock(plan)
        grid.apply(op,cardinal_frame(np.eye(4)),2,None,{})
        self.assertEqual(ndimage.label(grid.material)[1],1)
        self.assertTrue(grid.material[40,40,:].all(),'Keep the part inside the contour')
        self.assertFalse(grid.material[56,64,0],'Open the contour away from tabs')
        before=grid.material.copy()
        grid.apply({**op,'tabs':[]},cardinal_frame(np.eye(4)),2,None,{})
        self.assertEqual(ndimage.label(grid.material)[1],2,'Cutting just retained contour material frees part from frame')
        self.assertFalse(np.any(grid.material & ~before))
        matrix=np.diag([-1,1,-1,1]);matrix[:3,3]=[0,0,0]
        flipped=StockGrid([-10,-10,-2],[10,10,2],.25)
        flipped.apply(op,cardinal_frame(matrix),2,None,{})
        self.assertEqual(int(flipped.material.sum()),int(before.sum()),'Honor opposing cardinal frames')
        for change in [{'centerline_mm':[[0,0],[1,1],[2,2]]},{'cutter':{'shape':'ball','diameter_mm':2}},
                       {'centerline_mm':[[-6,-6],[-6,-6],[6,6],[-6,-6]]},
                       {'tabs':[{'center_mm':[100,100],'width_mm':5,'height_mm':1}]},
                       {'tabs':[{'center_mm':[0,-6],'width_mm':5,'height_mm':1}]*2},
                       {'tabs':[{'center_mm':[0,0],'width_mm':0,'height_mm':1}]},{'tabs':None}]:
            bad=copy.deepcopy(plan);bad['access_stock']['results'][0]['operations'][0].update(change)
            with self.subTest(change=change),self.assertRaises(ValueError):validate_access_stock(bad)

    def test_contour_tab_across_loop_seam(self):
        from makera_planning.access import contour_profile
        op={'centerline_mm':[[0,0],[10,0],[10,10],[0,10],[0,0]],'cutter':{'diameter_mm':2},
            'tabs':[{'center_mm':[0,0],'width_mm':6,'height_mm':2}]}
        points,heights=contour_profile(op,-5)
        self.assertAlmostEqual(heights[0],-3)
        self.assertAlmostEqual(heights[-1],-3)
        self.assertAlmostEqual(heights[1],-5)
        self.assertAlmostEqual(heights[-2],-5)

    def test_disconnected_diagnostic_preserves_every_piece_and_requires_review(self):
        op={'id':'split','kind':'pocket','regions':[{'kind':'rectangle','min':[-.5,-2],'max':[.5,2]}],
            'start_depth_mm':0,'end_depth_mm':4}
        plan={'target_state':'target','steps':[{'id':'top','operation_ids':['split'],
            'stock_mm':{'height':4},'part_to_cam_column_major':np.eye(4).ravel(order='F').tolist()}],
            'access_stock':{'bounds_mm':{'min':[-2,-2,-2],'max':[2,2,2]},'pitch_mm':.5,
                'results':[{'after_step':'top','operations':[op]}]}}
        stages={'states':{'target':{'positions':[[-1,0,0],[-1,1,1]]}}}
        with tempfile.TemporaryDirectory() as folder:
            base=Path(folder)
            with self.assertRaisesRegex(ValueError,'2 components; inspect'):
                attach_access_stock(copy.deepcopy(plan),copy.deepcopy(stages),base,base/'strict')
            report=json.loads((base/'strict/top-connectivity.json').read_text())
            self.assertEqual(report['connected_components'],2)
            self.assertTrue((base/'strict/top-disconnected.npz').is_file())
            plan['access_stock']['results'][0]['disconnected_stock_reason']='Keep unmachined waste visible for diagnosis.'
            attach_access_stock(plan,stages,base,base/'diagnostic')
            self.assertTrue(plan['expected_stock_validation']['requires_review'])
            self.assertEqual(stages['access_audit'][0]['connected_components'],2)
            with np.load(base/'diagnostic/top.npz') as saved:
                self.assertEqual(np.unpackbits(saved['bits'])[:512].sum(),384,'No component may be deleted to pass')

    def test_surface_and_opposing_pocket_join_through_a_partial_cell(self):
        grid=StockGrid([0,0,0],[4,4,10],.6)
        region={'kind':'rectangle','min':[0,0],'max':[4,4]}
        grid.apply({'kind':'pocket','regions':[region],'start_depth_mm':0,'end_depth_mm':4.7},cardinal_frame(np.eye(4)),10,None,{})
        matrix=np.diag([-1,1,-1,1]);matrix[:3,3]=[4,0,10]
        op={'kind':'surface','regions':[region],'start_depth_mm':0,'end_depth_mm':5.3,
            'reference_step_file':'air','cutter':{'shape':'flat','diameter_mm':.2}}
        grid.apply(op,cardinal_frame(matrix),10,None,{('air',1,2,-1):np.full(grid.shape[:2],-np.inf)})
        self.assertFalse(grid.material.any())

    def test_opposing_pockets_merge_partial_cells_without_erasing_a_real_skin(self):
        region={'kind':'rectangle','min':[0,0],'max':[4,4]}
        op={'kind':'pocket','regions':[region],'start_depth_mm':0,'end_depth_mm':4.7}
        matrix=np.diag([-1,1,-1,1]);matrix[:3,3]=[4,0,10]
        for bottom_depth,gap in [(5.3,False),(5.29,True)]:
            grid=StockGrid([0,0,0],[4,4,10],.6)
            grid.apply(op,cardinal_frame(np.eye(4)),10,None,{})
            grid.apply({**op,'end_depth_mm':bottom_depth},cardinal_frame(matrix),10,None,{})
            self.assertEqual(bool(grid.material.any()),gap)

    def test_complete_ordered_operation_contract(self):
        op={'id':'pocket','kind':'pocket','regions':[{'kind':'rectangle','min':[1,1],'max':[9,9]}],
            'start_depth_mm':0,'end_depth_mm':2}
        plan={'steps':[{'id':'top','operation_ids':['pocket']}],
            'access_stock':{'bounds_mm':{'min':[0,0,0],'max':[10,10,10]},'pitch_mm':.5,
                'results':[{'after_step':'top','operations':[op]}]}}
        validate_access_stock(plan)
        for field in ['bounds_mm','pitch_mm','results']:
            bad=copy.deepcopy(plan);bad['access_stock'].pop(field)
            with self.subTest(field=field),self.assertRaisesRegex(ValueError,field):validate_access_stock(bad)
        bad=copy.deepcopy(plan);bad['access_stock']['results'][0]['after_step']='wrong'
        with self.assertRaisesRegex(ValueError,'after_step'):validate_access_stock(bad)
        bad=copy.deepcopy(plan);bad['access_stock']['results'][0]['operations']=[]
        with self.assertRaisesRegex(ValueError,'IDs must match'):validate_access_stock(bad)
        for change in [{'kind':'unknown'},{'regions':[]},{'end_depth_mm':-1},
                       {'kind':'surface'},{'kind':'drill','point_angle_deg':118}]:
            bad=copy.deepcopy(plan);bad['access_stock']['results'][0]['operations'][0].update(change)
            with self.subTest(change=change),self.assertRaises(ValueError):validate_access_stock(bad)

    def test_polygon_pocket_preserves_islands_and_subcell_islands(self):
        grid=StockGrid([0,0,0],[10,10,3],1)
        op={'kind':'pocket','regions':[{'kind':'polygon','points':[[0,0],[10,0],[10,10],[0,10]],
             'holes':[[[4,4],[6,4],[6,6],[4,6]],[[1.3,1.3],[1.7,1.3],[1.7,1.7],[1.3,1.7]]]}],
             'start_depth_mm':0,'end_depth_mm':2}
        grid.apply(op,cardinal_frame(np.eye(4)),3,None,{})
        self.assertTrue(grid.material[4:6,4:6,:].all(),'Keep the full island column')
        self.assertTrue(grid.material[1,1,:].all(),'Protect an island entirely inside one cell')
        self.assertFalse(grid.material[8,8,2],'Machine the surrounding pocket')
        self.assertTrue(grid.material[:,:,0].all(),'Keep the declared floor')

    def test_top_preserves_overhung_stock_then_bottom_removes_it(self):
        grid=StockGrid([0,0,0],[10,10,10],.5)
        x,y,z=np.meshgrid(*grid.centres,indexing='ij')
        target=((x>=2)&(x<=8)&(y>=2)&(y<=8)&(z>=4)&(z<=6))|((x>=4)&(x<=6)&(y>=4)&(y<=6)&(z<=4))
        mesh=surface_mesh(target,grid.low,grid.spacing)
        vertices,triangles=np.array(mesh['positions']),np.array(mesh['triangles'])
        op={'kind':'surface','reference_step_file':'test','regions':[{'kind':'rectangle','min':[0,0],'max':[10,10]}],
            'start_depth_mm':0,'end_depth_mm':10,'cutter':{'shape':'flat','diameter_mm':.5}}
        top=cardinal_frame(np.eye(4));cache={('test',1,2,1):project_height(vertices,triangles,grid,2,1)}
        grid.apply(op,top,10,None,cache)
        self.assertTrue(grid.material[6,10,6],'top cannot cut underneath the roof')
        self.assertFalse(grid.material[6,10,16],'top should remove material above the roof')
        self.assertTrue(grid.material[target].all(),'finished material must survive')
        matrix=np.diag([-1,1,-1,1]);matrix[0,3]=10;matrix[2,3]=10
        bottom=cardinal_frame(matrix);cache[('test',1,2,-1)]=project_height(vertices,triangles,grid,2,-1)
        grid.apply(op,bottom,10,None,cache)
        self.assertFalse(grid.material[6,10,6],'bottom must now expose the undercut')
        self.assertTrue(grid.material[target].all())

    def test_side_drill_changes_part_only_at_its_stage_and_keeps_blind_tip(self):
        grid=StockGrid([0,0,0],[10,10,10],.25)
        self.assertTrue(grid.material[20,20,20])
        matrix=np.array([[0,1,0,-5],[0,0,1,-5],[1,0,0,-5],[0,0,0,1]])
        op={'kind':'drill','regions':[{'kind':'circle','center':[0,0],'radius':1.25}],
            'start_depth_mm':0,'end_depth_mm':8,'point_angle_deg':118}
        grid.apply(op,cardinal_frame(matrix),5,None,{})
        self.assertFalse(grid.material[20,20,20])
        self.assertTrue(grid.material[4,20,20],'blind hole does not pass through')
        self.assertTrue(grid.material[20,30,20],'adjacent wall survives')

    def test_large_surface_cutter_does_not_pre_drill_small_model_hole(self):
        grid=StockGrid([0,0,0],[10,10,10],.25)
        x,y,z=np.meshgrid(*grid.centres,indexing='ij')
        target=(z<=6)&((x-5)**2+(y-5)**2>=1)
        mesh=grid.mesh(target)
        height=project_height(np.array(mesh['positions']),np.array(mesh['triangles']),grid,2,1)
        op={'kind':'surface','reference_step_file':'test','regions':[{'kind':'rectangle','min':[0,0],'max':[10,10]}],
            'start_depth_mm':0,'end_depth_mm':10,'cutter':{'shape':'flat','diameter_mm':4}}
        frame=cardinal_frame(np.eye(4))
        grid.apply(op,frame,10,None,{('test',1,2,1):height})
        self.assertTrue(grid.material[20,20,12],'4 mm cutter must not expose the 2 mm hole')
        drill={'kind':'drill','regions':[{'kind':'circle','center':[5,5],'radius':1}],
            'start_depth_mm':4,'end_depth_mm':11,'point_angle_deg':118}
        grid.apply(drill,frame,10,None,{})
        self.assertFalse(grid.material[20,20,12],'the later drill must open the hole')

    def test_vertical_diagonal_face_does_not_fill_its_whole_bounding_box(self):
        grid=StockGrid([0,0,0],[5,5,5],.5)
        vertices=np.array([[0,0,0],[4,4,0],[4,4,4]])
        height=project_height(vertices,np.array([[0,1,2]]),grid,2,1)
        self.assertFalse(np.isfinite(height[2,6]))
        self.assertLessEqual(height[2,2],1.5+1e-8)

    def test_verified_drill_approach_opens_entry_straddling_cells(self):
        grid=StockGrid([0,0,0],[10,10,10],.25);frame=cardinal_frame(np.eye(4))
        grid.material[:,:,25:]=False
        op={'kind':'drill','regions':[{'kind':'circle','center':[5,5],'radius':1}],
            'start_depth_mm':3.9,'end_depth_mm':8,'point_angle_deg':118}
        grid.apply(op,frame,10,None,{})
        self.assertTrue(grid.material[20,20,24],'the cell straddles the 6.1 mm entry plane')
        guarded={**op,'approach_start_depth_mm':0,'reference_step_file':'protected'}
        height=np.full(grid.shape[:2],6.1)
        grid.apply(guarded,frame,10,None,{('protected',1,2,1):height})
        self.assertFalse(grid.material[20,20,24],'verified clear approach removes the artificial mouth cap')
        self.assertTrue(grid.material[20,30,24],'adjacent stock survives')
        self.assertEqual(op['start_depth_mm'],3.9,'native cut entry was not rewritten')

    def test_drill_approach_cannot_erase_an_overhead_protected_roof(self):
        grid=StockGrid([0,0,0],[10,10,10],.25);frame=cardinal_frame(np.eye(4))
        op={'kind':'drill','regions':[{'kind':'circle','center':[3,5],'radius':1},{'kind':'circle','center':[7,5],'radius':1}],
            'start_depth_mm':3.9,'end_depth_mm':8,'point_angle_deg':118,
            'approach_start_depth_mm':0,'reference_step_file':'protected'}
        height=np.full(grid.shape[:2],6.1);height[24:,:]=7
        with self.assertRaisesRegex(ValueError,'obstructs'):
            grid.apply(op,frame,10,None,{('protected',1,2,1):height})
        self.assertTrue(grid.material.all(),'reject before removing any stock')

    def test_drill_approach_does_not_hide_uncleared_raw_stock(self):
        grid=StockGrid([0,0,0],[10,10,10],.25);frame=cardinal_frame(np.eye(4))
        op={'kind':'drill','regions':[{'kind':'circle','center':[5,5],'radius':1}],
            'start_depth_mm':3.9,'end_depth_mm':8,'point_angle_deg':118,
            'approach_start_depth_mm':0,'reference_step_file':'protected'}
        with self.assertRaisesRegex(ValueError,'uncleared stock'):
            grid.apply(op,frame,10,None,{('protected',1,2,1):np.full(grid.shape[:2],6.1)})
        self.assertTrue(grid.material.all())

    def test_greedy_mesh_is_closed_and_has_correct_signed_volume(self):
        cells=np.ones((5,6,7),dtype=bool);cells[1:4,2:4,4:]=False
        mesh=surface_mesh(cells,np.zeros(3),np.ones(3))
        faces=np.array(mesh['triangles']);vertices=np.array(mesh['positions'])
        edges=Counter(tuple(sorted((int(a),int(b)))) for face in faces for a,b in zip(face,np.roll(face,-1)))
        self.assertEqual(set(edges.values()),{2})
        triangles=vertices[faces]
        volume=np.einsum('ij,ij->i',triangles[:,0],np.cross(triangles[:,1],triangles[:,2])).sum()/6
        self.assertAlmostEqual(volume,cells.sum())

    def test_rejects_non_cardinal_orientation(self):
        matrix=np.eye(4);matrix[:2,:2]=[[.8,-.6],[.6,.8]]
        with self.assertRaises(ValueError):cardinal_frame(matrix)


if __name__=='__main__':unittest.main()
