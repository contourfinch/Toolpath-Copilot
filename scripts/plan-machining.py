"""Run the reusable offline planning library from a JSON request."""
import argparse
import json
import sys
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from makera_planning import analyze_setup,propose_retention


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['analyze_setup','propose_retention'])
    parser.add_argument('--request',type=Path,required=True)
    parser.add_argument('--output-directory',type=Path,required=True)
    args=parser.parse_args()
    request_path=args.request.resolve()
    request=json.loads(request_path.read_text(encoding='utf-8-sig'))
    function=analyze_setup if args.action=='analyze_setup' else propose_retention
    result=function(request,args.output_directory.resolve(),request_path.parent)
    print(json.dumps(result,ensure_ascii=True))


if __name__=='__main__':main()
