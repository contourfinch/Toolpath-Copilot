"""Follow final cluster samples across the recorded native checkpoints."""
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.cluster_views import trace

if __name__=='__main__':
    print(json.dumps(trace(Path(sys.argv[1]),sys.argv[2]),allow_nan=False))
