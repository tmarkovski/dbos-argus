import { describe, expect, it } from "vitest";
import type { ScheduleActivity } from "./api.js";
import { activity, due, HOUR, MINUTE, NOW, schedule, scheduled, SECOND } from "./fixtures.js";
import { DAY } from "./format.js";
import { history, isoLocal, scheduleLines, scheduleNote, scheduleWord } from "./schedule-story.js";
import { plainText } from "./words.js";

const two = new Date(NOW).setHours(2, 0, 0, 0);
const failedLast = { recent: [scheduled(two, { status: "ERROR", duration_ms: 65 * SECOND })] };

const word = (s: ScheduleActivity) => scheduleWord(s, activity({ schedules: [s] }), NOW);
const note = (s: ScheduleActivity, others: ScheduleActivity[] = []) => {
  const n = scheduleNote(s, activity({ schedules: [s, ...others] }), NOW);
  return n && { ...n, text: plainText(n.text) };
};

describe("the order of schedules", () => {
  it("has those first that need a look, and paused ones last", () => {
    const all = [
      schedule({ name: "a-paused", active: false, missed: [due(two)] }),
      schedule({ name: "b-fine", ran: [due(two)] }),
      schedule({ name: "c-failed", ...failedLast }),
      schedule({ name: "d-missed", missed: [due(two)] }),
      schedule({ name: "a-fine", ran: [due(two)] }),
    ];
    const lines = scheduleLines(activity({ schedules: all }), NOW);
    expect(lines.map((l) => [l.name, l.glyph])).toEqual([
      ["d-missed", "warn"],
      ["c-failed", "fail"],
      ["a-fine", "ok"],
      ["b-fine", "ok"],
      ["a-paused", "wait"],
    ]);
    expect(lines[0].remark).toBe("Nothing ran at 02:00");
  });
});

describe("the state of a schedule", () => {
  it("is as precise as what is known", () => {
    expect(word(schedule({ active: false }))).toBe("Paused");
    expect(word(schedule({ missed: [due(two - DAY, two, 2)] }))).toBe("Nothing ran 2 times");
    expect(word(schedule(failedLast))).toBe("Its last run failed");
    expect(word(schedule({ ran: [due(two)], recent: [scheduled(two)] }))).toBe("Ran every time");
    expect(word(schedule({ recent: [scheduled(two - 3 * DAY)] }))).toBe("Not due in the last 24 hours");
    expect(word(schedule())).toBe("Hasn’t run yet");
  });

  it("goes by the last run that is over", () => {
    const recent = [scheduled(two, { status: "ERROR" }), scheduled(NOW - MINUTE, { status: "PENDING", duration_ms: null })];
    expect(word(schedule({ recent }))).toBe("Its last run failed");
  });
});

describe("a time that nothing ran at", () => {
  const nightly = schedule({ missed: [due(two)] });

  it("is only explained as far as the runs of others go", () => {
    const others = note(nightly, [schedule({ name: "other", ran: [due(two)] })]);
    expect(others).toMatchObject({ tone: "warn", title: "It should have run at 02:00" });
    expect(others?.text).toBe(
      "Other schedules ran around then, so the workers were up. It was probably paused or edited, and DBOS keeps " +
        "no record of either.",
    );
    expect(note(nightly, [schedule({ name: "other", missed: [due(two)] })])?.text).toContain(
      "what it looks like when the application was down",
    );
    expect(note(nightly)?.text).toContain("DBOS keeps no record of why.");
  });

  it("can be made up for", () => {
    const fix = note(nightly)?.fix;
    expect(fix?.text).toBe("To run it after all, backfill that time.");
    // Both ends are left out by DBOS, so they are a minute off.
    const [from, to] = [...(fix?.code ?? "").matchAll(/at\("(.+)"\)/g)].map(([, t]) => Date.parse(t));
    expect([from, to]).toEqual([two - MINUTE, two + MINUTE]);
    expect(fix?.code).toContain('DBOS.backfill_schedule(\n    "nightly-report",');
  });

  it("may be one of several, or followed by a run by hand", () => {
    const several = note(schedule({ missed: [due(two - 3 * DAY), due(two - DAY, two, 2)], by_hand: [NOW - 2 * HOUR] }));
    expect(several?.title).toBe("Nothing ran 3 times");
    expect(several?.text).toMatch(/^The first was due on Fri at 02:00 and the last at 02:00\. /);
    expect(several?.text).toMatch(/ It was started by hand at 12:36\.$/);
    expect(several?.fix?.text).toContain("those times");
  });
});

describe("the other notes", () => {
  it("say how to start a paused one again", () => {
    expect(note(schedule({ active: false }))).toMatchObject({
      tone: "plain",
      title: "It’s paused",
      fix: { code: 'DBOS.resume_schedule("nightly-report")' },
    });
  });

  it("lead to the run that failed", () => {
    const failed = note(schedule(failedLast));
    expect(failed).toMatchObject({
      tone: "fail",
      text: "generate_daily_report was due at 02:00 and failed after 65 s.",
    });
    expect(note(schedule({ ran: [due(two)], recent: [scheduled(two)] }))).toBeNull();
  });
});

describe("what its last runs were like", () => {
  it("counts failures", () => {
    const s = schedule({ usual_ms: 65 * SECOND, history_runs: 1440 });
    expect(history(s, NOW)).toBe("Height is how long it took, usually 65 s. None failed in the last 30 days.");
    expect(history({ ...s, history_failed: 8, last_failed_ms: two }, NOW)).toBe(
      "Height is how long it took, usually 65 s. Eight of 1,440 failed in the last 30 days, the last at 02:00.",
    );
  });
});

describe("times in code", () => {
  it("name the offset from UTC", () => {
    expect(isoLocal(NOW)).toMatch(/^2026-12-28T14:36[+-]\d\d:\d\d$/);
    expect(Date.parse(isoLocal(NOW))).toBe(NOW - 18 * SECOND);
  });
});
