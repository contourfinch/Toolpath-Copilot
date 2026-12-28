"""Execute a bounded offline stock-inspection request from the MCP adapter."""
import json
from pathlib import Path
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.stock_inspections import inspect_stock


def main():
    if len(sys.argv)!=2:raise ValueError('Usage: inspect-native-stock.py <request.json>')
    document=json.loads(Path(sys.argv[1]).read_text(encoding='utf-8-sig'))
    report=inspect_stock(document['kind'],document['request'])
    print(json.dumps({'ok':True,'query_count':len(report['queries'])}))


if __name__=='__main__':main()
