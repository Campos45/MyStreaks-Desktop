import assert from "node:assert/strict";
import test from "node:test";
import { DATE_LOCALES, LANGUAGES, TRANSLATIONS } from "../src/i18n.ts";
import { swapSyncIdOrder } from "../src/utils/reorder.ts";
import { getTagColor } from "../src/utils/tags.ts";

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
