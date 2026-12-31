"""`runs` channel — pushes `GET /api/runs` payloads.

Params are the query params of that route: `{range, q, name, queue_name, version,
application_name, finished_limit}`, all optional.
"""

from __future__ import annotations

from typing import Any

from ...db import db
from ...overview import RANGES
from ._sampled import SampledChannel, reject_unknown


class RunsChannel(SampledChannel):
    name = "runs"

    def validate_params(self, params: dict[str, Any] | None) -> dict[str, Any] | None:
        from ...main import RunListParams

        raw = params or {}
        reject_unknown(raw, set(RunListParams.model_fields))
        return RunListParams.model_validate(raw).model_dump()

    def refresh_ms(self, params: dict[str, Any]) -> int:
        return RANGES[params["range"]].refresh_ms // 2

    async def probe(self) -> tuple:
        return (*await db.live_cursor(), *await db.notifications_cursor())

    async def snapshot(self, params: dict[str, Any] | None) -> Any:
        # Lazy import to break the realtime → main → realtime cycle.
        from ...main import RunListParams, fetch_runs

        return (await fetch_runs(RunListParams.model_validate(params or {}))).model_dump(
            mode="json"
        )
