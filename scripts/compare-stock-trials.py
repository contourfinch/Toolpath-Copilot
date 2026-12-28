import json
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_trials import compare_trials

if __name__ == '__main__':
    data=compare_trials(json.loads(Path(sys.argv[1]).read_text('utf-8-sig')))
    print(json.dumps(data,allow_nan=False))
