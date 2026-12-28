"""Reusable offline CAM planning; no Studio or machine connection."""
from .analysis import analyze_setup, stock_components
from .retention import propose_retention
from .access import StockGrid, cardinal_frame

__version__ = "0.1.0"
__all__ = ["analyze_setup", "propose_retention", "stock_components", "StockGrid", "cardinal_frame"]
