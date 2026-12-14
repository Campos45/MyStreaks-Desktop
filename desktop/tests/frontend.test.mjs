import assert from "node:assert/strict";
import test from "node:test";
import { DATE_LOCALES, LANGUAGES, TRANSLATIONS } from "../src/i18n.ts";
import { swapSyncIdOrder } from "../src/utils/reorder.ts";
import { getTagColor } from "../src/utils/tags.ts";
import {
  buildTaskTimestamps,
  getContrastTextColor,
  isStreakCompletedOnIso,
  isStreakPendingOnDay,
  toIsoDate,
} from "../src/utils/schedule.ts";

test("getTagColor matches case-insensitively by tag type and falls back cleanly", () => {
  const tags = [
    { sync_id: "1", name: "Saúde", color: "#22c55e", type: "S" },
    { sync_id: "2", name: "Trabalho", color: "#3b82f6", type: "T" },
  ];
  assert.equal(getTagColor(tags, "saúde", "S"), "#22c55e");
  assert.equal(getTagColor(tags, "saúde", "T"), "#6366f1");
  assert.equal(getTagColor(tags, null, "S"), "#64748b");
  assert.equal(getTagColor(tags, "Desconhecida", "L"), "#6366f1");
});

test("all supported languages have complete translation dictionaries and 7 weekday labels", () => {
  const ptKeys = Object.keys(TRANSLATIONS.pt).sort();
  for (const { code } of LANGUAGES) {
    assert.ok(DATE_LOCALES[code], `Missing DATE_LOCALES for ${code}`);
    const dict = TRANSLATIONS[code];
    assert.ok(dict, `Missing TRANSLATIONS for ${code}`);
    assert.deepEqual(Object.keys(dict).sort(), ptKeys);
    assert.equal(dict.weekdayInitials.length, 7);
    assert.equal(dict.weekdayShort.length, 7);
  }
});

test("swapSyncIdOrder swaps adjacent items cleanly and ignores out-of-bounds moves", () => {
  assert.deepEqual(swapSyncIdOrder(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(swapSyncIdOrder(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
  assert.equal(swapSyncIdOrder(["a", "b", "c"], 0, -1), null);
  assert.equal(swapSyncIdOrder(["a", "b", "c"], 2, 1), null);
});

test("buildTaskTimestamps supports all-day tasks and optional end time", () => {
  const allDay = buildTaskTimestamps("2026-12-15", false, "09:00", "");
  assert.equal(allDay.isAllDay, true);
  assert.equal(allDay.endMs, null);
  assert.equal(toIsoDate(new Date(allDay.dueMs)), "2026-12-15");

  const startOnly = buildTaskTimestamps("2026-12-15", true, "14:30", "");
  assert.equal(startOnly.isAllDay, false);
  assert.equal(startOnly.endMs, null);
  assert.equal(new Date(startOnly.dueMs).getHours(), 14);
  assert.equal(new Date(startOnly.dueMs).getMinutes(), 30);

  const range = buildTaskTimestamps("2026-12-15", true, "09:00", "10:15");
  assert.equal(range.isAllDay, false);
  assert.ok(range.endMs > range.dueMs);

  const invalid = buildTaskTimestamps("2026-12-15", true, "11:00", "10:00");
  assert.ok(invalid.error);
});

test("streak completed vs pending helpers separate Diary vs Week cleanly", () => {
  const today = new Date(2026, 11, 14, 12, 0, 0); // Mon Dec 14 2026
  const tomorrow = new Date(2026, 11, 15, 12, 0, 0);
  const completedDaily = {
    type: "D",
    is_archived: false,
    completed_dates: [new Date(2026, 11, 14, 9, 0, 0).getTime()],
    notify_days: [],
  };
  assert.equal(isStreakCompletedOnIso(completedDaily, "2026-12-14"), true);
  assert.equal(isStreakPendingOnDay(completedDaily, today, today), false);
  assert.equal(isStreakPendingOnDay(completedDaily, tomorrow, today), true);

  const weeklyDoneMon = {
    type: "S",
    is_archived: false,
    completed_dates: [new Date(2026, 11, 14, 9, 0, 0).getTime()],
    notify_days: [1, 3, 5],
  };
  assert.equal(isStreakPendingOnDay(weeklyDoneMon, new Date(2026, 11, 16, 12, 0, 0), today), false);

  const weeklyNotDone = { ...weeklyDoneMon, completed_dates: [] };
  assert.equal(isStreakPendingOnDay(weeklyNotDone, new Date(2026, 11, 16, 12, 0, 0), today), true);
  assert.equal(isStreakPendingOnDay(weeklyNotDone, tomorrow, today), false);
});

test("getContrastTextColor picks dark ink on light badges and white on dark badges", () => {
  assert.equal(getContrastTextColor("#FFAB40"), "#111827");
  assert.equal(getContrastTextColor("#fef3c7"), "#111827");
  assert.equal(getContrastTextColor("#1e293b"), "#FFFFFF");
  assert.equal(getContrastTextColor("#6366f1"), "#FFFFFF");
});
