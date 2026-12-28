"""Shared guide entry point for captured native stock."""
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from makera_planning.native_stock import attach_native_stock
