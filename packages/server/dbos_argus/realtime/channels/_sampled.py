"""Base for channels whose snapshot is too expensive to take on every tick."""

from __future__ import annotations

import json
import time
from abc import abstractmethod
from typing import Any

from ...db import db
from ...overview import RANGES
from ..channel import KeyedChannel

# Searches make a key each, and a key outlives its subscribers.
_MAX_KEYS = 200


class SampledChannel(KeyedChannel):
    """Looks at the database once per refresh period and reuses the answer in
    between. An unchanged cursor is what makes the poller skip the snapshot."""

    def __init__(self) -> None:
        # params -> (refresh tick, what the database looked like on that tick)
        self._sampled: dict[str, tuple[int, tuple]] = {}

    @abstractmethod
    def refresh_ms(self, params: dict[str, Any]) -> int: ...

    async def probe(self) -> tuple:
        return await db.overview_cursor()

    async def cursor(self, params: dict[str, Any] | None) -> Any:
        params = params or {}
        now_ms = int(time.time() * 1000)
        tick = now_ms // self.refresh_ms(params)
        key = json.dumps(params, sort_keys=True)
        sampled = self._sampled.pop(key, None)
        if sampled is None or sampled[0] != tick:
            sampled = (tick, await self.probe())
        self._sampled[key] = sampled
        while len(self._sampled) > _MAX_KEYS:
            del self._sampled[next(iter(self._sampled))]
        # The bucket number moves the window along when nothing is running.
        return (*sampled[1], now_ms // RANGES[params["range"]].bucket_ms)


def validate_range(raw: dict[str, Any]) -> str:
    range_ = raw.get("range", "24h")
    if range_ not in RANGES:
        raise ValueError(f"range must be one of {list(RANGES)}")
    return range_


def reject_unknown(raw: dict[str, Any], known: set[str]) -> None:
    if unknown := set(raw) - known:
        raise ValueError(f"unknown params: {sorted(unknown)}")
