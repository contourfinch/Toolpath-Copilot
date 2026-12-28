import json
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_comparison import compare_snapshots


if __name__ == '__main__':
    samples=json.loads(Path(sys.argv[3]).read_text('utf-8')) if len(sys.argv)>3 else None
    print(json.dumps(compare_snapshots(Path(sys.argv[1]),Path(sys.argv[2]),samples),allow_nan=False))
