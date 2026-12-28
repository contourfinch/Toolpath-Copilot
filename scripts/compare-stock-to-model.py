"""Measure native stock against an original STEP on its captured voxel lattice."""
import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_accuracy import compare_plan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for opt in ('plan','step','scope','output','overlay-input'):
        parser.add_argument('--'+opt, required=True, type=Path)
    parser.add_argument('--tolerance-mm', type=float, default=.2)
    parser.add_argument('--deflection-mm', type=float, default=.015)
    parser.add_argument('--run-root',type=Path,help='Base for artifact provenance paths, normally the central run')
    review_args=parser.add_mutually_exclusive_group()
    review_args.add_argument('--clusters', type=Path)
    review_args.add_argument('--tabs-json', type=json.loads)
    args = parser.parse_args()
    review = (json.loads(args.clusters.read_text('utf-8-sig')),args.output.parent) if args.clusters else None
    report, overlay = compare_plan(args.plan.resolve(),args.step.resolve(),args.scope.resolve(),
                                   args.tolerance_mm,args.deflection_mm,lambda s: print(s,flush=True),cluster_review=review,tabs=args.tabs_json)
    if args.run_root:
        for key in ('step_path','scope_path','guide_plan_path','final_snapshot_path'):
            report['provenance'][key] = os.path.relpath(report['provenance'][key],args.run_root.resolve()).replace('\\','/')
    for path, obj in ((args.output,report),(args.overlay_input,overlay)):
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(json.dumps(obj,separators=(',',':'),allow_nan=False),encoding='utf-8')
    print(json.dumps(report['metrics'],indent=2))


if __name__ == '__main__':
    main()
