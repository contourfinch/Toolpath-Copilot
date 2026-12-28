"""Prepare a cardinally reoriented native snapshot for the next preview."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.native_stock import read_snapshot,prepare_native_reload


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshot',type=Path,required=True)
    parser.add_argument('--target',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--report',type=Path,required=True)
    args=parser.parse_args()
    record,columns=read_snapshot(args.snapshot)
    target=json.loads(args.target.read_text('utf-8'))
    if record.get('source_sha256')!=target['source_sha256']:raise ValueError('Target STEP hash differs from the saved stock frame')
    result,meta,sampling=prepare_native_reload(record,columns,target)
    raw=result.tobytes()
    with args.output.open('xb') as stream:stream.write(raw)
    args.report.write_text(json.dumps({'meta':meta,'source_sha256':record['sha256'],
        'prepared_sha256':hashlib.sha256(raw).hexdigest(),'sampling':sampling})+'\n',encoding='utf-8')


if __name__=='__main__':main()
