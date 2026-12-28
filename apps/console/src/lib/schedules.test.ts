import { describe, expect, it } from "vitest";
import { due, HOUR, MINUTE, NOW, schedule, scheduled } from "./fixtures.js";
import { DAY } from "./format.js";
import { cadence, cadenceAndNext, missedInWords, nextTimes, othersRan, zoneInWords } from "./schedules.js";

const two = new Date(NOW).setHours(2, 0, 0, 0);
const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A zone whose clock differs from this one's by an hour or more, whatever this one is. */
const elsewhere = new Date(NOW).getTimezoneOffset() === -330 ? "Europe/Berlin" : "Asia/Kolkata";

describe("times nothing ran at", () => {
  const nightly = schedule({ missed: [due(two)] });

  it("mentions other schedules only if they went on around then", () => {
    const words = (o: Parameters<typeof schedule>[0]) =>
      missedInWords(nightly, [nightly, schedule({ name: "other", ...o })], NOW);
    expect(words({ ran: [due(two)] })).toBe("Nothing ran at 02:00, though other schedules did");
    expect(words({ ran: [due(two + 5 * HOUR)] })).toBe("Nothing ran at 02:00");
    expect(words({ ran: [due(two - 9 * HOUR, two + 9 * HOUR, 108)] })).toContain("though other");
    // One that stopped at the same time says that the application was down.
    expect(
      words({ ran: [due(two - 20 * MINUTE)], missed: [due(two - 10 * MINUTE, two + 10 * MINUTE, 3)] }),
    ).toBe("Nothing ran at 02:00");
  });

  it("doesn't take its own runs for those of others", () => {
    const often = schedule({ ran: [due(two - 10 * MINUTE), due(two + 10 * MINUTE)], missed: [due(two)] });
    expect(othersRan(often, [often], often.missed[0])).toBe(false);
  });

  it("counts several, and makes nothing of others while it is paused", () => {
    const paused = schedule({ active: false, missed: [due(two - 3 * DAY, two, 4)] });
    const other = schedule({ name: "other", ran: [due(two)] });
    expect(missedInWords(paused, [paused, other], NOW)).toBe("Nothing ran 4 times, last at 02:00");
  });
});

describe("when it is due", () => {
  it("leaves out a time zone that makes no difference", () => {
    expect(cadence(schedule({ time_zone: here, next_ms: two + DAY }), NOW)).toBe("Every day at 02:00");
    expect(cadence(schedule({ time_zone: elsewhere, words: "Every 10 min" }), NOW)).toBe("Every 10 min");
  });

  it("names another one", () => {
    const away = schedule({ time_zone: elsewhere, next_ms: NOW + HOUR });
    const city = elsewhere.split("/")[1];
    expect(cadence(away, NOW)).toBe(`Every day at 02:00 in ${city}`);
    expect(zoneInWords(away, NOW)).toBe(`${city}, 15:36 here`);
    expect(cadenceAndNext({ ...away, active: false }, NOW)).toBe(`Every day at 02:00 in ${city}, paused`);
    expect(zoneInWords(schedule({ words: "Every 10 min" }), NOW)).toBe("UTC");
    expect(zoneInWords(schedule({ words: "Every 10 min", time_zone: "US/Eastern" }), NOW)).toBe("US/Eastern");
    expect(zoneInWords(schedule({ words: "Every 10 min", time_zone: "America/Argentina/Buenos_Aires" }), NOW)).toBe(
      "Buenos Aires",
    );
  });

  it("falls back to the expression, and copes with a zone it doesn't know", () => {
    const odd = schedule({ words: null, cron: "3 4 5 6 *", time_zone: "Mars/Olympus", recent: [scheduled(NOW)] });
    expect(cadence(odd, NOW)).toMatch(/^3 4 5 6 \*( Mars\/Olympus)?$/);
  });

  it("says when the next one is", () => {
    const at = (minutes: number) => NOW - 18 * 1000 + minutes * MINUTE;
    const often = schedule({ words: "Every 10 min", next_ms: at(4), upcoming: [4, 14, 24, 34].map((m) => due(at(m))) });
    expect(cadenceAndNext(often, NOW)).toBe("Every 10 min, next at 14:40");
    expect(nextTimes(often, NOW)).toBe("14:40, 14:50, 15:00");
    expect(nextTimes({ ...often, upcoming: [due(at(4), at(184), 19)] }, NOW)).toBe("14:40");
    expect(nextTimes({ ...often, active: false }, NOW)).toBe("None while it’s paused");
    expect(cadenceAndNext(schedule({ time_zone: here, next_ms: two + DAY }), NOW)).toBe("Every day at 02:00");
  });
});
