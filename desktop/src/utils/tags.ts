import type { TagDto } from "../types";

export function getTagColor(
  tags: TagDto[],
  tagName: string | null | undefined,
  type: "S" | "T" | "L"
): string {
  if (!tagName) return "#64748b";
  const lower = tagName.toLowerCase();
  const found = tags.find(
    (tg) => tg.name.toLowerCase() === lower && tg.type === type
  );
  return found?.color || "#6366f1";
}
