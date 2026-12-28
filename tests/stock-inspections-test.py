"""Analytic stock errors, real source geometry, guarded frames and local routes."""
import copy
import gzip
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import numpy as np
from build123d import Align,Axis,Box,Cylinder,export_step

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.native_stock import COLUMN_DTYPE,DEXEL_SHA256,STUDIO_SHA256,encode_native_columns
from makera_planning.stock_inspections import inspect_stock,planar_pitch,passage_result


def main():
    unittest.main()


class StockInspectionTests(unittest.TestCase):
    def test_passage_plug(self):
        target=np.zeros((4,5),bool)
        stock=target.copy()
        def status():return passage_result(target,stock,np.arange(4),.1)
        self.assertEqual(status()['status'],'sampled_clear')
        stock[1,2]=True
        self.assertEqual(status()['status'],'partial_stock')
        stock[1:3]=True
        self.assertEqual(status()['blocked_mm'],.2)
        target[1,1]=True
        self.assertEqual(status()['status'],'intersects_target')

    def test_planar_sampling_budget(self):
        bounds=(-50,-40,50,40)
        self.assertAlmostEqual(planar_pitch(bounds,.1,121,20_000_000,False),.3)
        self.assertEqual(planar_pitch((0,0,20,20),.1,121,20_000_000,False),.1)
        with self.assertRaisesRegex(ValueError,'sample limit.*uv_bounds_mm'):
            planar_pitch(bounds,.1,121,20_000_000,True)

    def setUp(self):
        self.directory=tempfile.TemporaryDirectory();self.root=Path(self.directory.name)
        self.pitch=.25;self.size=[4,4,4]
        self.model=Box(4,4,2,align=(Align.MIN,)*3)
        self.columns=np.zeros((16,16),dtype=COLUMN_DTYPE)
        self.columns['count']=1;self.columns['segments'][:,:,0,1]=2

    def tearDown(self):self.directory.cleanup()

    def run_inspection(self,kind,queries,**options):
        snapshot,source=make_snapshot(self.root,self.model,self.columns,self.size,self.pitch,options.pop('frame',None))
        request={'snapshot_path':str(snapshot),'source_step_path':str(source),
                 'output_directory':str(self.root/f'result-{len(list(self.root.glob("result-*")))}'),
                 {'planar':'faces','connection':'connections','sections':'sections'}[kind]:queries,**options}
        Path(request['output_directory']).mkdir()
        report=inspect_stock(kind,request)
        for query in report['queries']:
            for key in ('figure','samples'):
                path=Path(request['output_directory'])/query[key]['path']
                self.assertEqual(digest(path.read_bytes()),query[key]['sha256'])
        return report,Path(request['output_directory'])

    def test_plane_mask_excludes_hole_and_separates_excess_from_gouge(self):
        self.model-=Cylinder(.7,4,align=(Align.CENTER,Align.CENTER,Align.MIN)).translate((2,2,-1))
        self.columns['segments'][:,:8,0,1]=2.25
        self.columns['segments'][:,8:,0,1]=1.75
        report,output=self.run_inspection('planar',[face_query()])
        row=report['queries'][0];stats=row['statistics']
        self.assertLess(stats['sample_count'],256)
        self.assertEqual(stats['measured_count'],stats['sample_count'])
        self.assertGreater(stats['excess_beyond_reporting_distance_count'],80)
        self.assertGreater(stats['missing_beyond_reporting_distance_count'],80)
        self.assertAlmostEqual(stats['min_offset_mm'],-.275,delta=.03)
        self.assertAlmostEqual(stats['max_offset_mm'],.225,delta=.03)
        with np.load(output/row['samples']['path'],allow_pickle=False) as data:
            self.assertEqual(data['status'][8,8],-1,'The intended CAD hole must not become a gouge sample')

    def test_search_censoring_and_missing_material_never_become_zero(self):
        self.columns['segments'][:,:8,0,1]=3
        self.columns['count'][:,8:]=0
        report,_=self.run_inspection('planar',[face_query(search_outward_mm=.2,search_inward_mm=.2)])
        stats=report['queries'][0]['statistics']
        self.assertEqual(stats['measured_count'],0)
        self.assertEqual(stats['outer_limit_censored_count'],128)
        self.assertEqual(stats['no_material_censored_count'],128)
        self.assertIsNone(stats['min_offset_mm'])

    def test_oblique_source_plane_and_native_pose_are_not_axis_assumptions(self):
        theta=np.radians(31);c,s=np.cos(theta),np.sin(theta)
        frame=np.array([[c,0,s,10],[0,1,0,-4],[-s,0,c,3],[0,0,0,1]])
        self.model=self.model.rotate(Axis.Y,31).translate((10,-4,3))
        origin=(frame@np.array([2,2,2,1]))[:3].tolist()
        query=face_query(plane={'origin_mm':origin,'normal':frame[:3,2].tolist()},u_direction=frame[:3,0].tolist())
        report,_=self.run_inspection('planar',[query],frame=frame)
        stats=report['queries'][0]['statistics']
        self.assertEqual(stats['measured_count'],256)
        self.assertLess(abs(stats['min_offset_mm']),.04)
        self.assertLess(abs(stats['max_offset_mm']),.04)

    def test_multiple_material_intervals_are_flagged(self):
        self.columns['count']=2
        self.columns['segments'][:,:,0,1]=1.3
        self.columns['segments'][:,:,1,0]=1.6
        self.columns['segments'][:,:,1,1]=2
        report,_=self.run_inspection('planar',[face_query(search_inward_mm=1)])
        self.assertEqual(report['queries'][0]['statistics']['multiple_material_runs_count'],256)

    def test_section_records_known_missing_and_excess_areas(self):
        self.columns['count'][:,:8]=0
        self.columns['segments'][:,8:,0,1]=3
        query={'label':'vertical cut','plane':{'origin_mm':[0,2,0],'normal':[0,-1,0]},
               'u_direction':[1,0,0],'uv_bounds_mm':[0,0,4,4]}
        report,_=self.run_inspection('sections',[query])
        row=report['queries'][0]
        self.assertEqual(row['sample_counts'],{'air':96,'excess_stock':32,'missing_cad_material':64,'matching_material':64})
        self.assertEqual(row['sampled_area_mm2']['missing_cad_material'],4)
        self.assertEqual(row['sampled_area_mm2']['excess_stock'],2)

    def test_own_corridor_rejects_alternate_route(self):
        self.pitch=1;self.size=[8,8,2]
        material=np.zeros((8,8,2),dtype=bool)
        material[0:2,:,:]=True;material[6:8,:,:]=True
        material[:,1,:]=True;material[:,6,:]=True
        self.columns=encode_native_columns(material,np.array(self.size))
        self.model=Box(*self.size,align=(Align.MIN,)*3)
        query=connection_query()
        connected,_=self.run_inspection('connection',[query])
        self.assertTrue(connected['queries'][0]['connected'])
        material[3:5,1,:]=False
        self.columns=encode_native_columns(material,np.array(self.size))
        disconnected,_=self.run_inspection('connection',[query])
        self.assertFalse(disconnected['queries'][0]['connected'])
        broad=copy.deepcopy(query);broad['roi_bounds_mm']['max'][1]=8
        alternate,_=self.run_inspection('connection',[broad])
        self.assertTrue(alternate['queries'][0]['connected'],'The broader ROI admits the OTHER bridge, so the caller must isolate its route')

    def test_empty_anchor_is_unknown_and_overlapping_anchors_are_rejected(self):
        self.pitch=1;self.size=[8,8,2]
        material=np.ones((8,8,2),dtype=bool);material[:2,:,:]=False
        self.columns=encode_native_columns(material,np.array(self.size))
        query=connection_query()
        report,_=self.run_inspection('connection',[query])
        self.assertIsNone(report['queries'][0]['connected'])
        query['waste_bounds_mm']=query['root_bounds_mm']
        with self.assertRaisesRegex(ValueError,'disjoint'):self.run_inspection('connection',[query])

    def test_guards_completion_source_frame_selection_and_sampling(self):
        snapshot,source=make_snapshot(self.root,self.model,self.columns,self.size,self.pitch)
        output=self.root/'guard';output.mkdir()
        request={'snapshot_path':str(snapshot),'source_step_path':str(source),'output_directory':str(output),'faces':[face_query()]}
        original=json.loads(snapshot.read_text())
        altered=copy.deepcopy(original);altered['completion']['engine']['pending_load']=True
        snapshot.write_text(json.dumps(altered))
        with self.assertRaisesRegex(ValueError,'settled'):inspect_stock('planar',request)
        altered=copy.deepcopy(original);altered['source_sha256']='0'*64;snapshot.write_text(json.dumps(altered))
        with self.assertRaisesRegex(ValueError,'identity'):inspect_stock('planar',request)
        altered=copy.deepcopy(original);altered['source_to_world_column_major'][0]=-1;snapshot.write_text(json.dumps(altered))
        with self.assertRaisesRegex(ValueError,'reflected'):inspect_stock('planar',request)
        snapshot.write_text(json.dumps(original));request['pitch_mm']=.001
        with self.assertRaisesRegex(ValueError,'sample limit'):inspect_stock('planar',request)
        request.pop('pitch_mm');request['faces'][0]['source_face_indices']=[1]
        with self.assertRaisesRegex(ValueError,'exactly one'):inspect_stock('planar',request)
        request['faces'][0].pop('source_face_indices');request['faces'][0]['uv_bounds_mm']=[3,0,1,3]
        with self.assertRaisesRegex(ValueError,'positive extents'):inspect_stock('planar',request)


def make_snapshot(root,model,columns,size,pitch,frame=None):
    source=root/'part.step';export_step(model,source)
    data=columns.tobytes();(root/'columns.gz').write_bytes(gzip.compress(data))
    frame=np.eye(4) if frame is None else frame
    record={'studio_sha256':STUDIO_SHA256,'dexel_sha256':DEXEL_SHA256,'source_sha256':digest(source.read_bytes()),
        'sha256':digest(data),'columns_file':'columns.gz','engine_to_source_column_major':frame.T.ravel().tolist(),
        'source_to_world_column_major':np.linalg.inv(frame).T.ravel().tolist(),
        'engine_bounds_mm':{'min':[0,0,0],'max':size},
        'meta':{'nx':columns.shape[1],'ny':columns.shape[0],'pitch_mm':pitch,'xy_bounds':[0,0,*size[:2]],
                'z_max_mm':size[2],'column_stride':164,'max_intervals':20,'byte_length':len(data)},
        'completion':{'path_ids':['analytic-fixture'],'playback':{'value':1,'maximum':1},
            'engine':{'pending_load':False,'pending_seek':False},
            'completion_evidence':{'native_finished_observation':{'finished':True,'path_ids':['analytic-fixture']}}}}
    path=root/'stock.json';path.write_text(json.dumps(record));return path,source


def face_query(**changes):
    return {'label':'top face','plane':{'origin_mm':[0,0,2],'normal':[0,0,1]},'u_direction':[1,0,0],
            'search_outward_mm':.5,'search_inward_mm':.5,'depth_step_mm':.025,'reporting_distance_mm':.1,**changes}


def connection_query():
    return {'label':'lower bridge only','roi_bounds_mm':{'min':[0,0,0],'max':[8,3,2]},
        'root_bounds_mm':{'min':[0,0,0],'max':[2,3,2]},'waste_bounds_mm':{'min':[6,0,0],'max':[8,3,2]}}


def digest(data):return hashlib.sha256(data).hexdigest()


if __name__=='__main__':main()
