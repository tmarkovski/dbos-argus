"""`workflow-page` channel — pushes `GET /api/workflow-names/{name}` payloads, or
null when the workflow has no runs in the range.

Params: `{name: string, range: "1h" | "24h" | "7d" | "30d"}`; `range` defaults to
"24h".
"""

from __future__ import annotations

from typing import Any

from ...overview import RANGES
from ._sampled import SampledChannel, reject_unknown, validate_range


class WorkflowPageChannel(SampledChannel):
    name = "workflow-page"

    def validate_params(self, params: dict[str, Any] | None) -> dict[str, Any] | None:
        raw = params or {}
        reject_unknown(raw, {"name", "range"})
        name = raw.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError("workflow-page channel requires params.name (non-empty string)")
        return {"name": name, "range": validate_range(raw)}

    def refresh_ms(self, params: dict[str, Any]) -> int:
        return RANGES[params["range"]].refresh_ms

    async def snapshot(self, params: dict[str, Any] | None) -> Any:
        # Lazy import to break the realtime → main → realtime cycle.
        from ...main import fetch_workflow_page

        raw = params or {}
        page = await fetch_workflow_page(raw["name"], raw["range"])
        return None if page is None else page.model_dump(mode="json")
