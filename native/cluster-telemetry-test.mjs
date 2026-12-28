import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {clusterTelemetry} from './cluster-telemetry.mjs';

const root=await mkdtemp(join(tmpdir(),'cluster-telemetry-'));
const path=join(root,'clusters.json');
process.env.MAKERA_EVENT_LOG=join(root,'events.jsonl');
try{
  const review={report_sha256:'one',metrics:{scoped_iou:.91,finished_part_iou:.98},
    additional_findings:3,triage:{},findings:[1,2,3,4].map(n=>({
      id:'C00'+n,volume_mm3:n,review:n<3?{representative:'C001'}:{},
      details:{target_distance_sample_mm:{p95:n/10,maximum:n/5}},
      spread:{shape:'ridge',long_axis:n===1?[.707,.707,0]:[-1,0,0]}
    }))};
  const get=(options={})=>clusterTelemetry(path,review,options);
  const a=await get({event:'analysis'});
  assert.equal(a.counts.detected,7);
  assert.equal(a.counts.actionable,2);
  assert.equal(a.counts.summarized,2);
  assert.equal(a.ranked_distribution.long_axis.x,3);
  assert.equal(a.ranked_distribution.long_axis.oblique,1);
  assert.equal(a.ranked_distribution.short_axis.unknown,4);
  assert.equal(a.ranked_distribution.volume_mm3.p50,2);
  assert.equal(a.ranked_distribution.depth_p95_mm.p90,.4);
  assert.equal(a.ranked_distribution.peak_mm.max,.8);
  assert(!('inspected_ids' in a));
  await Promise.all(['C001','C002','C001'].map(id=>get({event:'inspection',ids:[id]})));
  const b=await get({includeIds:true});
  assert.deepEqual(b.inspected_ids,['C001','C002']);
  assert.deepEqual(b.uninspected_ids,['C003','C004']);
  review.report_sha256='two';
  assert.equal((await get()).counts.inspected,0);
  assert.equal((await clusterTelemetry(path,{report_sha256:'legacy',findings:[]})).counts.actionable,null);
  await writeFile(join(root,'blocked'),'occupied');
  process.env.MAKERA_EVENT_LOG=join(root,'blocked','events.jsonl');
  const fail=await get({event:'analysis'});
  assert.equal(fail.status,'unavailable');
  assert.equal(fail.scoped_iou,.91);
  console.log('Cluster telemetry counts, distributions, identity, concurrency and storage failure passed.');
}finally{await rm(root,{recursive:true,force:true});}
