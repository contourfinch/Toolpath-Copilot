import hashlib
import gzip
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_accuracy import (compare_plan, exposed_faces, final_stock, measure_accuracy,
                                            guide_setup_poses, scope_exclusions,
                                            validate_captured_frame, verify_roi_contains_meshes)
from makera_planning.native_stock import COLUMN_DTYPE, DEXEL_SHA256, STUDIO_SHA256
from makera_planning.stock_voxelization import (Lattice, load_step_meshes, rigid_transform, rasterize_solid,
                                                sample_native_material, transform_points, voxelize_solids)


class StockAccuracyTests(unittest.TestCase):
    def setUp(self):
        self.grid = Lattice(np.zeros(3), .25, (24,24,24))
        self.identity = np.eye(4)

    def test_exact_box_face_area_and_error(self):
        target = np.zeros((8,8,8),dtype=bool)
        target[1:5,1:5,1:5] = True
        report = measure_accuracy(target,target.copy(),np.zeros_like(target),.25)
        self.assertEqual(report['iou'],1)
        self.assertEqual(report['target_mm3'],1)
        self.assertEqual(report['surface_p95_mm'],0)
        self.assertEqual(report['within_tolerance'],1)
        self.assertEqual(report['surface_coverage']['target']['full_area_mm2'],6)

    def test_excess_and_overcut_do_not_cancel(self):
        target = np.zeros((7,7,7),dtype=bool)
        target[1:5,1:5,1:5] = True
        stock = target.copy()
        stock[4,4,4], stock[5,4,4], stock[6,4,4] = False,True,True
        mask = np.zeros_like(target)
        mask[4,4,4] = mask[6,4,4] = True
        r = measure_accuracy(target,stock,mask,1)
        self.assertEqual((r['excess_mm3'],r['overcut_mm3'],r['excluded_stock_mm3']),(1,1,1))
        self.assertEqual(r['raw_full_blank']['excess_mm3'],2)
        self.assertAlmostEqual(r['iou'],63/65)
        self.assertEqual(r['overcut_pct_target'],100/64)

    def test_no_artificial_boundary_at_roi(self):
        # A stock bar spans two sides of the evaluation boundary. Clipping it
        # first would invent a face in the YZ plane at X=4.
        bar = np.zeros((8,3,3),dtype=bool)
        bar[1:7,1,1] = True
        mask = np.zeros_like(bar)
        mask[4:,:,:] = True
        points, total = exposed_faces(bar,mask,1)
        self.assertEqual(total,26)
        self.assertEqual(len(points),13)
        self.assertFalse(np.any(np.all(points==[4,1.5,1.5],axis=1)))
        r = measure_accuracy(bar,np.zeros_like(bar),mask,1)
        self.assertIsNone(r['surface_p95_mm'])
        self.assertIsNone(r['within_tolerance'])

    def test_symmetric_area_weighted_slab_distance(self):
        target = np.zeros((6,16,16),dtype=bool)
        stock = target.copy()
        target[1:3,2:14,2:14] = True
        stock[2:4,2:14,2:14] = True
        report = measure_accuracy(target,stock,np.zeros_like(stock),.25,tolerance_mm=.25)
        self.assertAlmostEqual(report['surface_p95_mm'],.25)
        self.assertEqual(report['within_tolerance'],1)
        self.assertAlmostEqual(report['surface_coverage']['stock']['full_area_mm2'],24)

    def test_unpaired_ray_is_unknown(self):
        vertices = np.array([[0,0,1],[2,0,1],[0,2,1]],dtype=float)
        with self.assertRaisesRegex(ValueError,'Unpaired'):
            rasterize_solid(vertices,np.array([[0,1,2]]),self.grid)

    def test_step_hole_and_rotated_native_frame(self):
        from build123d import Align,Box,Cylinder,Pos,export_step
        align = (Align.MIN,)*3
        with tempfile.TemporaryDirectory() as name:
            path = Path(name)/'bores.step'
            body = Pos(.38,.62,.44)*Box(4,4,3,align=align)
            body -= Pos(2.38,2.62,.44)*Cylinder(.65,3,align=(Align.CENTER,Align.CENTER,Align.MIN))
            export_step(body,path)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            meshes = load_step_meshes(path,digest,deflection=.008)
            self.assertAlmostEqual(meshes[0][2],48-3*np.pi*.65**2,places=7)
            stock = voxelize_solids(meshes,self.grid,self.identity)
            x,y,z = np.meshgrid(*(self.grid.centres(i) for i in range(3)),indexing='ij')
            expected = ((x >= .38) & (x < 4.38) & (y >= .62) & (y < 4.62)
                        & (z >= .44) & (z < 3.44) & ((x-2.38)**2+(y-2.62)**2 > .65**2))
            np.testing.assert_array_equal(stock,expected)
            angle=.32
            pose=np.array([[np.cos(angle),-np.sin(angle),0,.9],
                           [np.sin(angle),np.cos(angle),0,-.8],[0,0,1,.5],[0,0,0,1]])
            translated = [(transform_points(meshes[0][0],pose),meshes[0][1],meshes[0][2])]
            np.testing.assert_array_equal(voxelize_solids(translated,self.grid,pose),expected)
            with self.assertRaisesRegex(ValueError,'hash'):
                load_step_meshes(path,'0'*64)
            with self.assertRaisesRegex(ValueError,'clips'):
                verify_roi_contains_meshes({'roi_bounds_mm':{'min':[0,0,0],'max':[2,6,6]}},meshes)
            with self.assertRaisesRegex(ValueError,'coverage'):
                voxelize_solids(meshes,Lattice(np.zeros(3),.25,(2,2,2)),self.identity)

    def test_cli_measures_original_step_against_verified_native_chain(self):
        with tempfile.TemporaryDirectory() as name:
            base=Path(name)
            plan,record=write_test_inputs(base)
            cli=Path(__file__).resolve().parents[1]/'scripts/compare-stock-to-model.py'
            subprocess.run([sys.executable,str(cli),'--step','input.step','--plan','plan.json','--scope','scope.json',
                            '--output','metrics.json','--overlay-input','overlay.json','--run-root','.'],
                           cwd=base,capture_output=True,check=True)
            measured=json.loads((base/'metrics.json').read_text())
            self.assertEqual(measured['metrics']['iou'],1)
            self.assertEqual(measured['metrics']['target_mm3'],8)
            self.assertEqual(measured['provenance']['final_snapshot_path'],'native.json')
            self.assertEqual(measured['provenance']['chain'][0]['simulated_path_ids'],['op'])
            self.assertEqual(measured['provenance']['guide_setups'],
                             [{'id':'top','part_to_cam_column_major':None,'part_to_fixture_column_major':None}])
            self.assertEqual(json.loads((base/'overlay.json').read_text())['layers']['excess']['displayed_count'],0)
            record['completion']['engine']['pending_seek']=True
            (base/'native.json').write_text(json.dumps(record))
            with self.assertRaisesRegex(ValueError,'settled'):
                final_stock(plan,base)

    def test_oversized_lattice_is_cropped_to_roi_without_changing_scores(self):
        import makera_planning.stock_voxelization as voxels
        with tempfile.TemporaryDirectory() as name:
            base=Path(name)
            write_test_inputs(base,nx=12,ny=10,height=3)
            (base/'scope.json').write_text(json.dumps({'roi_bounds_mm':{'min':[-.2,-.2,-.2],'max':[2.2,2.2,2.2]}}))
            full,_=compare_plan(base/'plan.json',base/'input.step',base/'scope.json')
            limit=voxels.MAX_VOXELS
            voxels.MAX_VOXELS=500
            try:
                cropped,_=compare_plan(base/'plan.json',base/'input.step',base/'scope.json')
            finally:
                voxels.MAX_VOXELS=limit
        crop=cropped['provenance']['lattice_crop']
        self.assertIsNone(full['provenance']['lattice_crop'])
        self.assertEqual(crop['full_shape_xyz'],[12,10,6])
        self.assertLess(np.prod(crop['shape_xyz']),500)
        for key in ('iou','excess_mm3','overcut_mm3','surface_p95_mm','within_tolerance','excluded_stock_mm3'):
            self.assertAlmostEqual(cropped['metrics'][key],full['metrics'][key])
        self.assertEqual(cropped['metrics']['raw_full_blank'],full['metrics']['raw_full_blank'])
        self.assertGreater(full['metrics']['excluded_stock_mm3'],0)

    def test_mid_measurement_edits_refuse_stale_provenance(self):
        for changed in ('scope.json','plan.json','input.step','native.json','columns.gz'):
            with self.subTest(changed=changed), tempfile.TemporaryDirectory() as name:
                base=Path(name)
                write_test_inputs(base)
                def modify_after_scope(message):
                    if message.startswith('Completed volume'):
                        with (base/changed).open('ab') as stream:
                            stream.write(b' ')
                with self.assertRaisesRegex(ValueError,'changed during measurement'):
                    compare_plan(base/'plan.json',base/'input.step',base/'scope.json',progress=modify_after_scope)

    def test_seed_frame_and_capture_rotations_are_independently_bound(self):
        digest='c'*64
        pose=np.array([[0,1,0,20],[-1,0,0,8],[0,0,1,7],[0,0,0,1]],dtype=float)
        offset=np.eye(4)
        offset[:3,3]=[37,-12,9]
        native={'source_to_world_column_major':pose.T.ravel().tolist(),
                'engine_to_source_column_major':(np.linalg.inv(pose)@offset).T.ravel().tolist(),
                'seed':{'source_frame_sha256':digest}}
        validate_captured_frame(native,digest)
        with self.assertRaisesRegex(ValueError,'seed source frame'):
            validate_captured_frame(dict(native,seed={'source_frame_sha256':'d'*64}),digest)
        with self.assertRaisesRegex(ValueError,'rotations disagree'):
            validate_captured_frame(dict(native,engine_to_source_column_major=offset.T.ravel().tolist()),digest)
        validate_captured_frame(dict(native,seed={}),digest)

    def test_physical_guide_poses_are_preserved_separately_from_capture(self):
        flip=np.diag([-1,1,-1,1]).ravel().tolist()
        top={'id':'top','part_to_cam_column_major':np.eye(4).ravel().tolist()}
        bottom={'id':'bottom','part_to_cam_column_major':flip,'part_to_fixture_column_major':flip}
        poses=guide_setup_poses({'steps':[top,bottom]})
        self.assertEqual(poses,[dict(top,part_to_fixture_column_major=None),bottom])

    def test_mask_does_not_exclude_solid_and_invalid_frame_rejected(self):
        target=np.ones(self.grid.shape,dtype=bool)
        scope={'exclude_boxes_mm':[{'min':[0,0,0],'max':[4,4,4]}]}
        mask=scope_exclusions(self.grid,self.identity,scope,Path('.'),target,.015)
        self.assertFalse(mask.any())
        with self.assertRaisesRegex(ValueError,'clips'):
            scope_exclusions(self.grid,self.identity,dict(scope,roi_bounds_mm=scope['exclude_boxes_mm'][0]),
                             Path('.'),target,.015)
        with self.assertRaisesRegex(ValueError,'reflected'):
            rigid_transform(np.diag([-1,1,1,1]).ravel())
        with self.assertRaisesRegex(ValueError,'physical setups'):
            final_stock({'steps':[{'id':'one'}],'native_stock':{'results':[{'after_step':'two'}]}},Path('.'))

    def test_rotated_stage_is_sampled_at_lattice_centres(self):
        cols=np.zeros((2,4),dtype=COLUMN_DTYPE)
        cols['count'][:]=1
        cols['segments'][:,:,0,1]=1
        cols['count'][0,3]=0
        # Stage engine X/Y are source Y/-X: source (x,y) = (-ey+1, ex).
        stage_to_source=np.array([[0,-1,0,1],[1,0,0,0],[0,0,1,0],[0,0,0,1]],dtype=float)
        record={'engine_to_source_column_major':stage_to_source.T.ravel().tolist(),
                'meta':{'pitch_mm':.5,'xy_bounds':[0,0,2,1]}}
        grid=Lattice(np.zeros(3),.5,(2,4,2))
        material=sample_native_material(cols,record,grid,np.eye(4))
        expected=np.ones(grid.shape,dtype=bool)
        expected[1,3,:]=False
        np.testing.assert_array_equal(material,expected)

    def test_independent_stages_intersect_and_require_enclosing_blanks(self):
        with tempfile.TemporaryDirectory() as name:
            base=Path(name)
            plan,blank=write_test_inputs(base)
            write_independent_stages(base,plan,blank,mill_height=2.5)
            result,_=compare_plan(base/'plan.json',base/'input.step',base/'scope.json')
            m=result['metrics']
            self.assertAlmostEqual(m['overcut_mm3'],.625)
            self.assertAlmostEqual(m['iou'],7.375/8)
            self.assertEqual(result['provenance']['stage_combination']['blank_stage'],'blank')
        with tempfile.TemporaryDirectory() as name:
            base=Path(name)
            plan,blank=write_test_inputs(base)
            write_independent_stages(base,plan,blank,mill_height=1)
            with self.assertRaisesRegex(ValueError,'enclose the physical blank'):
                compare_plan(base/'plan.json',base/'input.step',base/'scope.json')

    def test_guide_shows_independent_stages_as_cumulative_stock(self):
        from makera_planning.native_stock import attach_native_stock
        with tempfile.TemporaryDirectory() as name:
            base=Path(name)
            plan,blank=write_test_inputs(base)
            write_independent_stages(base,plan,blank,mill_height=2.5)
            guide=json.loads((base/'plan.json').read_text(encoding='utf-8'))
            guide['native_stock']['display_pitch_mm']=.5
            stages={'states':{}}
            attach_native_stock(guide,stages,base,lambda transform:None)
            self.assertEqual(stages['stage_combination']['blank_stage'],'blank')
            self.assertEqual([s['stock'] for s in guide['steps']],['native-after-mill','native-after-blank'])
            # The first stage's enclosing preview blank is clipped to the physical blank height.
            heights=[np.array(stages['states'][k]['positions']).reshape(-1,3)[:,2].max() for k in ('native-initial','native-after-mill')]
            self.assertEqual(heights,[2,2])

    def test_rotary_physical_blank_is_a_cylinder(self):
        from makera_planning.native_stock import physical_blank_points
        record={'engine_to_source_column_major':np.eye(4).ravel().tolist(),
                'engine_bounds_mm':{'min':[0,0,0],'max':[10,4,4]},
                'rotary_stock':{'axis':'engine_x','diameter_mm':4,'length_mm':10,'axis_engine_yz_mm':[2,2]}}
        inside=physical_blank_points(record,np.array([[5,2,2],[5,.2,.2],[5,2,3.9],[11,2,2]]))
        self.assertEqual(inside.tolist(),[True,False,True,False])


def write_independent_stages(base,plan,blank,mill_height):
    def stage(columns_file,cols,height,op):
        raw=cols.tobytes()
        (base/columns_file).write_bytes(gzip.compress(raw))
        record=json.loads(json.dumps(blank))
        record.update(columns_file=columns_file,sha256=hashlib.sha256(raw).hexdigest())
        record['engine_bounds_mm']={'min':[0,0,0],'max':[2,2,height]}
        record['completion']['path_ids']=[op]
        record['completion']['completion_evidence']['native_finished_observation']['path_ids']=[op]
        return record
    blank_cols=np.zeros((4,4),dtype=COLUMN_DTYPE)
    blank_cols['count'][:]=1
    blank_cols['segments'][:,:,0,1]=2
    blank_cols['segments'][0,0,0,1]=1
    mill_cols=np.zeros((4,4),dtype=COLUMN_DTYPE)
    mill_cols['count'][:]=1
    mill_cols['segments'][:,:,0,1]=mill_height
    mill_cols['segments'][3,3,0,1]=.5
    records={'mill.json':stage('mill.gz',mill_cols,mill_height,'mill-op'),'blank.json':stage('blank.gz',blank_cols,2,'blank-op')}
    for filename,record in records.items():
        (base/filename).write_text(json.dumps(record),encoding='utf-8')
    plan=dict(plan,steps=[{'id':'mill','operation_ids':['mill-op']},{'id':'blank','operation_ids':['blank-op']}],
              native_stock={'combination':'independent_stage_intersection','blank_stage':'blank',
                            'results':[{'after_step':'mill','snapshot_file':'mill.json'},
                                       {'after_step':'blank','snapshot_file':'blank.json'}]})
    (base/'plan.json').write_text(json.dumps(plan),encoding='utf-8')


def write_test_inputs(base,nx=4,ny=4,height=2):
    from build123d import Align,Box,export_step
    export_step(Box(2,2,2,align=(Align.MIN,)*3),base/'input.step')
    digest=hashlib.sha256((base/'input.step').read_bytes()).hexdigest()
    cols=np.zeros((ny,nx),dtype=COLUMN_DTYPE)
    cols['count'][:]=1
    cols['segments'][:,:,0,1]=height
    raw=cols.tobytes()
    (base/'columns.gz').write_bytes(gzip.compress(raw))
    transform=np.eye(4).ravel().tolist()
    record={'source_sha256':digest,'sha256':hashlib.sha256(raw).hexdigest(),
            'studio_sha256':STUDIO_SHA256,'dexel_sha256':DEXEL_SHA256,'columns_file':'columns.gz',
            'meta':{'nx':nx,'ny':ny,'pitch_mm':.5,'xy_bounds':[0,0,nx*.5,ny*.5],
                    'column_stride':164,'max_intervals':20,'byte_length':len(raw)},
            'engine_bounds_mm':{'min':[0,0,0],'max':[nx*.5,ny*.5,height]},
            'engine_to_source_column_major':transform,'source_to_world_column_major':transform,
            'completion':{'path_ids':['op'],'playback':{'value':1,'maximum':1},
                          'engine':{'pending_load':False,'pending_seek':False},
                          'completion_evidence':{'native_finished_observation':{'finished':True,'path_ids':['op']}}}}
    plan={'units':'mm','source_sha256':digest,'steps':[{'id':'top','operation_ids':['op']}],
          'native_stock':{'results':[{'after_step':'top','snapshot_file':'native.json'}]}}
    for filename,value in [('native.json',record),('plan.json',plan),('scope.json',{})]:
        (base/filename).write_text(json.dumps(value),encoding='utf-8')
    return plan,record


if __name__ == '__main__':
    unittest.main()
