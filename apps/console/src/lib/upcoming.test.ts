import { describe, expect, it } from "vitest";
import { activity, HOUR, live, liveRun, MINUTE, NOW, schedule, waiting } from "./fixtures.js";
import { upcoming } from "./upcoming.js";

const message = (minutes: number) => ({ kind: "message" as const, until_ms: NOW + minutes * MINUTE });

describe("the next hour", () => {
  it("puts waits, timeouts, delayed runs and schedules in order", () => {
    const events = upcoming(
      live({
        runs: [
          liveRun({ workflow_id: "a", wait: message(10) }),
          // The timeout comes before the wait would end.
          liveRun({ workflow_id: "b", name: "agent", wait: message(40), deadline_ms: NOW + 5 * MINUTE }),
          liveRun({ workflow_id: "c", name: "nap", wait: { kind: "sleep", until_ms: NOW + 2 * HOUR } }),
        ],
        waiting: [
          waiting({
            delayed: true,
            name: "send_campaign",
            runs: [
              {
                workflow_id: "d",
                label: '"spring"',
                priority: 0,
                created_ms: NOW,
                delay_until_ms: NOW + 20 * MINUTE,
              },
            ],
          }),
        ],
      }),
      activity({
        schedules: [
          schedule({ name: "rollup", words: "Every 10 min", next_ms: NOW + 3 * MINUTE }),
          schedule({ name: "sweep", words: "Every 10 min", next_ms: NOW + 3 * MINUTE }),
          schedule({ name: "nightly", next_ms: NOW + 12 * HOUR }),
        ],
      }),
      NOW,
    );
    expect(events.map((e) => [e.kind, e.title, e.note])).toEqual([
      ["start", "rollup and sweep", "every 10 min"],
      ["timeout", "agent times out", "b"],
      ["wait", "fulfill_order stops waiting for a message", "a"],
      ["start", "send_campaign starts", '"spring"'],
    ]);
  });

  it("counts runs that do the same thing in the same minute", () => {
    const runs = ["a", "b", "c"].map((workflow_id) => liveRun({ workflow_id, wait: message(9) }));
    const [event, ...others] = upcoming(live({ runs }), null, NOW);
    expect(others).toEqual([]);
    expect(event.title).toBe("3 fulfill_order runs stop waiting for a message");
    expect(event.note).toBe("a, b and 1 more");
  });
});
