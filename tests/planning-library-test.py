"""Geometric planning behavior on synthetic models, independent of Studio."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from build123d import Box,export_step,import_step
from makera_planning import analyze_setup,propose_retention,stock_components,StockGrid
from makera_planning.retention import export_protection
import numpy as np


class PlanningTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.model=self.root/'target.step';export_step(Box(8,6,4),self.model)
        self.request={'units':'mm','model_file':'target.step','model_sha256':hashlib.sha256(self.model.read_bytes()).hexdigest(),
            'stock_bounds_mm':{'min':[-10,-9,-5],'max':[10,9,5]}}

    def tearDown(self):self.temp.cleanup()

    def test_analysis_carries_stock_and_bounds_depth_by_flute(self):
        request={**self.request,'direction':'+z','pitch_mm':1,'cutter':{'shape':'flat','diameter_mm':2,'flute_length_mm':4}}
        result=analyze_setup(request,self.root/'top',self.root)
        self.assertTrue(result['depth_limited_by_flute']);self.assertGreater(result['candidate_removed_mm3'],0)
        request.update(direction='-z',incoming_state_file=result['artifacts']['stock_state'])
        second=analyze_setup(request,self.root/'bottom',self.root)
        self.assertLess(second['remaining_stock_mm3'],result['remaining_stock_mm3'])
        self.assertTrue(Path(second['artifacts']['preview']).is_file())

    def test_tabs_have_real_roots_and_export_no_frame(self):
        request={**self.request,'constraints':self.constraints(),'setups':[{'id':'side','direction':'+x','access_windows':[
            {'id':'bore','min':[4,-1,-1],'max':[10,1,1]}]}]}
        result=propose_retention(request,self.root/'tabs',self.root)
        self.assertTrue(result['cam_ready'],result['issues']);self.assertEqual(len(result['selected']),4)
        self.assertTrue(all(b['root_area_mm2']>=2 for b in result['selected']))
        self.assertTrue(Path(result['artifacts']['protection_reference_step']).is_file())
        self.assertEqual(hashlib.sha256(self.model.read_bytes()).hexdigest(),request['model_sha256'])
        self.assertEqual(result['geometry_policy'],'tabs_only')
        tabs=import_step(result['artifacts']['tabs_step'])
        target=import_step(self.model).solids()[0]
        reference=import_step(result['artifacts']['protection_reference_step'])
        self.assertEqual(len(tabs.solids()),4)
        self.assertTrue(reference.is_valid)
        self.assertEqual(len(reference.solids()),1)
        self.assertAlmostEqual(reference.volume-target.volume,4*2*2*3,places=5)
        self.assertAlmostEqual(reference.cut(target,*tabs.solids()).volume,0,places=6)
        for tab in tabs.solids():self.assertAlmostEqual(tab.bounding_box().size.Z,2,places=5)
        self.assertFalse(reference.solids()[0].is_inside((9,8,4)))
        self.assertFalse((self.root/'tabs/carrier.step').exists())
        bounds=reference.bounding_box()
        self.assertLessEqual(bounds.max.X,7.001)
        self.assertLessEqual(bounds.max.Y,6.001)

    def test_old_carrier_constraints_are_rejected(self):
        request={**self.request,'constraints':{**self.constraints(),'rail_width_mm':2,'rail_band_mm':1}}
        with self.assertRaisesRegex(ValueError,'Tabs-only'):
            propose_retention(request,self.root/'old-carrier',self.root)
        self.assertFalse((self.root/'old-carrier').exists())

    def test_export_cannot_add_full_height_supports_as_tabs(self):
        output=self.root/'oversized';output.mkdir()
        wall={'axis':'x','bounds_mm':{'min':[-5,-1,-5],'max':[-1,1,5]}}
        with self.assertRaisesRegex(ValueError,'Only declared tab boxes'):
            export_protection(import_step(self.model).solids()[0],np.array([-10,-9,-5]),np.array([10,9,5]),
                              self.constraints(),[wall],[],output)
        self.assertEqual(list(output.iterdir()),[])

    def test_all_access_blocked_is_infeasible_not_fake_tabs(self):
        request={**self.request,'constraints':self.constraints(),'keepout_boxes':[self.request['stock_bounds_mm']]}
        result=propose_retention(request,self.root/'blocked',self.root)
        self.assertEqual(result['status'],'infeasible');self.assertFalse(result['cam_ready'])
        self.assertNotIn('artifacts',result)

    def test_bad_hash_is_rejected(self):
        request={**self.request,'model_sha256':'0'*64,'constraints':self.constraints()}
        with self.assertRaisesRegex(ValueError,'SHA256'):propose_retention(request,self.root/'bad',self.root)

    def test_bridge_overlap_cannot_invent_stock_outside_blank(self):
        constraints={**self.constraints(),'root_overlap_mm':30}
        result=propose_retention({**self.request,'constraints':constraints},self.root/'outside',self.root)
        self.assertFalse(result['cam_ready']);self.assertEqual(result['status'],'infeasible')
        self.assertGreater(result['rejected_counts']['outside_blank'],0)

    def test_loose_stock_is_located_without_deleting_it(self):
        grid=StockGrid([0,0,0],[4,2,2],1);grid.material[2,:,:]=False
        before=grid.material.copy();report=stock_components(grid)
        self.assertEqual(report['connected_components'],2);self.assertTrue(report['requires_review'])
        self.assertEqual([c['volume_mm3'] for c in report['largest_components']],[8,4])
        self.assertTrue((before==grid.material).all())

    @staticmethod
    def constraints():return {'width_mm':2,'height_mm':2,'root_overlap_mm':1,'extension_mm':3,'min_root_area_mm2':2,
        'count':4,'tangent_samples':5,'height_samples':3}


if __name__=='__main__':unittest.main()
