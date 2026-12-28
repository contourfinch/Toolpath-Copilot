"""Native snapshots must preserve intervals, completion binding and seed lineage."""
import copy
import gzip
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.access import StockGrid
from makera_planning.stock_comparison import measure_removed_stock
from makera_planning.native_stock import (COLUMN_DTYPE,STUDIO_SHA256,DEXEL_SHA256,MAX_NATIVE_STOCK_BYTES,
    read_snapshot,validate_snapshot_step,sample_columns,column_volume,prepare_native_reload,encode_native_columns,fit_native_interval_limit,
    read_snapshot_chain,attach_native_stock)


class NativeStockTests(unittest.TestCase):
    def test_large_snapshot_headers_use_four_gib_ceiling_before_reading_payload(self):
        self.assertEqual(MAX_NATIVE_STOCK_BYTES,4*1024**3)
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'snapshot.json'
            for nx,ny in [(3000,2100),(4000,4000),(MAX_NATIVE_STOCK_BYTES//164,1)]:
                record={'studio_sha256':STUDIO_SHA256,'dexel_sha256':DEXEL_SHA256,
                    'meta':{'nx':nx,'ny':ny,'pitch_mm':.1,'xy_bounds':[0,0,nx*.1,ny*.1],
                        'column_stride':164,'max_intervals':20,'byte_length':nx*ny*164},'columns_file':'columns.gz'}
                path.write_text(json.dumps(record))
                with patch('makera_planning.native_stock.gzip.open',side_effect=RuntimeError('Payload read reached')):
                    with self.assertRaisesRegex(RuntimeError,'Payload read reached'):read_snapshot(path)
            record['meta']['nx']=MAX_NATIVE_STOCK_BYTES//164+1
            path.write_text(json.dumps(record))
            with patch('makera_planning.native_stock.gzip.open') as payload:
                with self.assertRaisesRegex(ValueError,'supported bound'):read_snapshot(path)
                payload.assert_not_called()

    def test_comparison_measures_distance_to_air_and_reports_source_location(self):
        grid = StockGrid([0,0,0],[5,5,5],1)
        initial = grid.material.copy()
        final = initial.copy()
        final[2,2,2:] = False
        transform = np.eye(4)
        transform[0,3] = 10
        report = measure_removed_stock(initial,final,grid,transform.T.flatten())
        self.assertEqual(report['max_sampled_thickness_mm'],3)
        self.assertEqual(report['worst_source_xyz_mm'],[12.5,2.5,2.5])
        self.assertEqual(report['removed_samples'],3)
        with self.assertRaisesRegex(ValueError,'adds material'):
            measure_removed_stock(final,initial,grid,transform.T.flatten())

    def test_grid_ceiling_allows_one_billion_without_reserving_it_for_smaller_jobs(self):
        for high,pitch,shape in [([1,2,3],1,(1,2,3)),([100,80,16],.1,(1000,800,160)),
                                 ([1000,1000,1000],1,(1000,1000,1000))]:
            with self.subTest(shape=shape),patch('makera_planning.access.np.ones') as allocate:
                grid=StockGrid([0,0,0],high,pitch)
                self.assertEqual(grid.shape,shape)
                allocate.assert_called_once_with(shape,dtype=bool)
        with patch('makera_planning.access.np.ones') as allocate:
            with self.assertRaisesRegex(ValueError,'1 billion'):
                StockGrid([0,0,0],[1000,1000,1001],1)
            allocate.assert_not_called()

    def test_interval_limit_only_fills_bounded_small_air_gaps(self):
        material=np.tile([True,False,False],22)[None,None,:]
        original=material.copy()
        report=fit_native_interval_limit(material,np.array([1,1,6.6]))
        self.assertTrue(np.all(material[original]))
        self.assertEqual(report['filled_cells'],4)
        self.assertAlmostEqual(report['max_gap_mm'],.2)
        self.assertEqual(int(encode_native_columns(material,np.array([1,1,6.6]))['count'][0,0]),20)
        large=np.tile([True,False,False,False],21)[None,None,:]
        unchanged=large.copy()
        with self.assertRaisesRegex(ValueError,'exceeds allowed'):
            fit_native_interval_limit(large,np.array([1,1,8.4]))
        np.testing.assert_array_equal(large,unchanged)
        report=fit_native_interval_limit(large,np.array([1,1,8.4]),.3)
        self.assertEqual(report['filled_cells'],3)
        self.assertAlmostEqual(report['allowed_gap_mm'],.3)

    def test_quarter_turn_reloads_native_material_without_predicting_cuts(self):
        material=np.array([[[1,0],[0,1]],[[1,1],[0,0]],[[0,1],[1,0]]],dtype=bool)
        columns=encode_native_columns(material,np.array([3,2,2]))
        identity=np.eye(4)
        record={'engine_to_source_column_major':identity.T.flatten().tolist(),
            'engine_bounds_mm':{'min':[0,0,0],'max':[3,2,2]},
            'meta':{'nx':3,'ny':2,'pitch_mm':1,'xy_bounds':[0,0,3,2]}}
        matrix=np.array([[1,0,0,0],[0,0,-1,2],[0,1,0,0],[0,0,0,1]])
        target={'source_to_engine_column_major':matrix.T.flatten().tolist(),'stock_mm':{'length':3,'width':2,'height':2}}
        transformed,meta,sampling=prepare_native_reload(record,columns,target)
        actual=sample_columns(transformed,meta,StockGrid([0,0,0],[3,2,2],1))
        np.testing.assert_array_equal(actual,np.flip(material.transpose(0,2,1),axis=1))
        self.assertIn('resampled',sampling)
        target['stock_mm']['length']=4
        with self.assertRaisesRegex(ValueError,'same physical blank'):prepare_native_reload(record,columns,target)

    def test_parallel_flip_preserves_fractional_native_interval_endpoints(self):
        columns=np.zeros((1,2),dtype=COLUMN_DTYPE);columns['count']=1
        columns['segments'][0,0,0]=[.23,1.67];columns['segments'][0,1,0]=[.12,.85]
        record={'engine_to_source_column_major':np.eye(4).T.flatten().tolist(),
            'engine_bounds_mm':{'min':[0,0,0],'max':[2,1,2]},
            'meta':{'nx':2,'ny':1,'pitch_mm':1,'xy_bounds':[0,0,2,1]}}
        matrix=np.array([[-1,0,0,2],[0,1,0,0],[0,0,-1,2],[0,0,0,1]])
        target={'source_to_engine_column_major':matrix.T.flatten().tolist(),'stock_mm':{'length':2,'width':1,'height':2}}
        transformed,_,sampling=prepare_native_reload(record,columns,target)
        np.testing.assert_allclose(transformed['segments'][0,0,0],[1.15,1.88],atol=1e-6)
        np.testing.assert_allclose(transformed['segments'][0,1,0],[.33,1.77],atol=1e-6)
        self.assertIn('Exact native intervals',sampling)

    def test_native_intervals_and_voids_survive_decoding(self):
        columns=np.zeros((1,2),dtype=COLUMN_DTYPE)
        columns['count'][0,1]=2
        columns['segments'][0,1,:2]=[[0,.3],[.7,1]]
        with tempfile.TemporaryDirectory() as folder:
            base=Path(folder);raw=columns.tobytes()
            meta={'nx':2,'ny':1,'pitch_mm':.1,'xy_bounds':[0,0,.2,.1],
                'column_stride':164,'max_intervals':20,'byte_length':len(raw)}
            record={'studio_sha256':STUDIO_SHA256,'dexel_sha256':DEXEL_SHA256,
                'columns_file':'columns.gz','sha256':hashlib.sha256(raw).hexdigest(),'meta':meta}
            (base/'columns.gz').write_bytes(gzip.compress(raw))
            path=base/'snapshot.json';path.write_text(json.dumps(record))
            _,decoded=read_snapshot(path)
            grid=StockGrid([0,0,0],[.2,.1,1],.1)
            material=sample_columns(decoded,meta,grid)
            self.assertFalse(material[0].any())
            self.assertEqual(material[1,0].tolist(),[True,True,True,False,False,False,False,True,True,True])
            self.assertAlmostEqual(column_volume(decoded,.1),.006,places=8)
            (base/'columns.gz').write_bytes(gzip.compress(raw+b'extra'))
            with self.assertRaisesRegex(ValueError,'length/hash'):read_snapshot(path)

    def test_completion_and_saved_seed_are_required_for_cumulative_stock(self):
        step={'operation_ids':['cut']}
        record={'completion':{'path_ids':['cut'],'engine':{'pending_load':False,'pending_seek':False},
            'playback':{'value':1,'maximum':1},'completion_evidence':{'native_finished_observation':{'finished':True,'path_ids':['cut']}}}}
        validate_snapshot_step(record,step,None)
        with self.assertRaisesRegex(ValueError,'preceding snapshot'):
            validate_snapshot_step(record,step,{'sha256':'previous'})
        record['seed']={'applied':1,'source_sha256':'previous','readback_sha256':'previous'}
        validate_snapshot_step(record,step,{'sha256':'previous'})
        failed=copy.deepcopy(record);failed['completion']['engine']['pending_seek']=True
        with self.assertRaisesRegex(ValueError,'settled'):validate_snapshot_step(failed,step,{'sha256':'previous'})
        with self.assertRaisesRegex(ValueError,'operation IDs'):validate_snapshot_step(record,{'operation_ids':['other']},None)


class CachedStockGuideTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name);self.records=[]
        for i,op in enumerate(['top-a','top-b','bottom-a','bottom-b']):
            columns=np.zeros((1,2),dtype=COLUMN_DTYPE);columns['count']=1
            columns['segments'][:,:,:,1]=1-i*.1
            raw=columns.tobytes();identity=np.eye(4).T.flatten().tolist()
            frame=identity if i<2 else np.diag([-1,1,-1,1]).T.flatten().tolist()
            record={'studio_sha256':STUDIO_SHA256,'dexel_sha256':DEXEL_SHA256,'source_sha256':'source',
                'source_to_world_column_major':identity,'engine_to_source_column_major':frame,
                'engine_bounds_mm':{'min':[0,0,0],'max':[.2,.1,1]},
                'meta':{'nx':2,'ny':1,'pitch_mm':.1,'xy_bounds':[0,0,.2,.1],
                    'column_stride':164,'max_intervals':20,'byte_length':len(raw),'version':i,'progress':[i,i,1]},
                'columns_file':f'{i}.gz','sha256':hashlib.sha256(raw).hexdigest(),
                'completion':{'path_ids':[op],'engine':{'pending_load':False,'pending_seek':False},
                    'playback':{'value':1,'maximum':1},'completion_evidence':{'native_finished_observation':{'finished':True,'path_ids':[op],'generation':i}}},
                'seed':None if not i else {'source_sha256':self.records[-1]['sha256'],'applied':1,
                    'prepared_sha256':'prepared','readback_sha256':'prepared'}}
            self.records.append(record);(self.base/f'{i}.gz').write_bytes(gzip.compress(raw));self.save(i)
        self.top={'id':'top','operation_ids':['top-a','top-b']}
        self.bottom={'id':'bottom','operation_ids':['bottom-a','bottom-b']}

    def save(self,i):
        (self.base/f'{i}.json').write_text(json.dumps(self.records[i]))

    def test_chain_renders_only_final_stock_and_preserves_actual_completion(self):
        plan={'source_sha256':'source','steps':[self.top,self.bottom],
            'native_stock':{'display_pitch_mm':.1,'results':[
                {'after_step':'top','snapshot_files':['0.json','1.json']},
                {'after_step':'bottom','snapshot_files':['2.json','3.json']}]}}
        stages={'states':{}}
        verified=attach_native_stock(plan,stages,self.base,lambda _:None)
        self.assertEqual(stages['states']['native-after-bottom']['previous_state'],'native-after-top')
        self.assertEqual(stages['native_stock_audit'][1]['checkpoints'][0]['seed_sha256'],self.records[1]['sha256'])
        self.assertEqual(verified['bottom']['operation_ids'],self.bottom['operation_ids'])
        self.assertEqual(verified['bottom']['completion']['path_ids'],['bottom-b'])
        self.assertEqual(verified['bottom']['checkpoint_count'],2)

    def test_whole_setup_snapshot_still_works(self):
        r=self.records[0];r['completion']['path_ids']=self.top['operation_ids']
        r['completion']['completion_evidence']['native_finished_observation']['path_ids']=self.top['operation_ids'];self.save(0)
        record,_,audit=read_snapshot_chain(self.base,{'snapshot_file':'0.json'},self.top,None,'source')
        self.assertEqual(record,r);self.assertEqual(len(audit),1)

    def test_missing_reordered_repeated_or_wrong_operations_fail(self):
        for files in [['1.json'],['1.json','0.json'],['0.json'],['0.json','1.json','2.json']]:
            with self.subTest(files=files),self.assertRaisesRegex(ValueError,'ordered setup operations|complete the setup'):
                read_snapshot_chain(self.base,{'snapshot_files':files},self.top,None,'source')
        with self.assertRaisesRegex(ValueError,'ordered setup operations'):
            read_snapshot_chain(self.base,{'snapshot_files':['0.json','1.json']},{'operation_ids':['top-a','changed']},None,'source')

    def test_corrupt_payload_and_incomplete_endpoint_fail(self):
        (self.base/'1.gz').write_bytes(gzip.compress(b'bad'))
        with self.assertRaisesRegex(ValueError,'length/hash'):
            read_snapshot_chain(self.base,{'snapshot_files':['0.json','1.json']},self.top,None,'source')
        self.records[0]['completion']['engine']['pending_seek']=True;self.save(0)
        with self.assertRaisesRegex(ValueError,'settled'):
            read_snapshot_chain(self.base,{'snapshot_files':['0.json']},{'operation_ids':['top-a']},None,'source')

    def test_wrong_parent_unseeded_bottom_and_failed_readback_fail(self):
        for change in ['parent','blank','readback']:
            with self.subTest(change=change):
                original=copy.deepcopy(self.records[2])
                if change=='parent':self.records[2]['seed']['source_sha256']='other-top'
                elif change=='blank':self.records[2]['seed']=None
                else:self.records[2]['seed']['readback_sha256']='wrong'
                self.save(2)
                with self.assertRaisesRegex(ValueError,'preceding snapshot'):
                    read_snapshot_chain(self.base,{'snapshot_files':['2.json','3.json']},self.bottom,self.records[1],'source')
                self.records[2]=original

    def test_stale_source_engine_and_pose_fail(self):
        for key,value,message in [('source_sha256','changed','source STEP'),('studio_sha256','changed','build identity'),
            ('engine_to_source_column_major',np.diag([-1,1,-1,1]).T.flatten().tolist(),'frame or grid')]:
            with self.subTest(key=key):
                original=copy.deepcopy(self.records[1]);self.records[1][key]=value;self.save(1)
                with self.assertRaisesRegex(ValueError,message):
                    read_snapshot_chain(self.base,{'snapshot_files':['0.json','1.json']},self.top,None,'source')
                self.records[1]=original

    def test_ambiguous_empty_and_duplicate_file_lists_fail(self):
        for row in [{},{'snapshot_files':[]},{'snapshot_files':['0.json','0.json']},
                    {'snapshot_file':'0.json','snapshot_files':['0.json']}]:
            with self.subTest(row=row),self.assertRaises(ValueError):
                read_snapshot_chain(self.base,row,self.top,None,'source')


if __name__=='__main__':unittest.main()
