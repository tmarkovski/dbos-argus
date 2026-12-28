"""`live` channel — pushes the same payload shape as `GET /api/live`."""

from __future__ import annotations

from typing import Any

from ...db import db
from ..channel import BroadcastChannel


class LiveChannel(BroadcastChannel):
    name = "live"

    async def cursor(self, params: dict[str, Any] | None) -> Any:
        return await db.live_cursor()

    async def snapshot(self, params: dict[str, Any] | None) -> Any:
        # Lazy import to break the realtime → main → realtime cycle.
        from ...main import fetch_live

        return (await fetch_live()).model_dump(mode="json")
