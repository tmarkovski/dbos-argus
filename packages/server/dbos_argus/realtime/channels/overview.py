"""`overview` channel — pushes `GET /api/overview` payloads.

Params: `{range: "1h" | "24h" | "7d" | "30d"}` — defaults to "24h".
"""

from __future__ import annotations

from typing import Any

from ...db import db
from ...overview import RANGES
from ._sampled import SampledChannel, reject_unknown, validate_range


class OverviewChannel(SampledChannel):
    name = "overview"

    def validate_params(self, params: dict[str, Any] | None) -> dict[str, Any] | None:
        raw = params or {}
        reject_unknown(raw, {"range"})
        return {"range": validate_range(raw)}

    def refresh_ms(self, params: dict[str, Any]) -> int:
        return RANGES[params["range"]].refresh_ms

    async def probe(self) -> tuple:
        return (*await db.overview_cursor(), *await db.notifications_cursor())

    async def snapshot(self, params: dict[str, Any] | None) -> Any:
        # Lazy import to break the realtime → main → realtime cycle.
        from ...main import fetch_overview

        return (await fetch_overview((params or {})["range"])).model_dump(mode="json")
