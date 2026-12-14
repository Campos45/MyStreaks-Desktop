import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import UnderlineExt from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import {
  Plus,
  Pin,
  Archive,
  Trash2,
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Strikethrough,
  Search,
  Heading1,
  Heading2,
  Heading3,
  Quote,
  Code,
  Minus,
  CheckSquare,
  Check,
  Undo2,
  Redo2,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  X,
} from "lucide-react";
import { TRANSLATIONS, type LangCode } from "../i18n";
import type { ListChecklistItemDto, ListDto, TagDto } from "../types";
import { getTagColor } from "../utils/tags";
import { swapSyncIdOrder } from "../utils/reorder";
import { getContrastTextColor } from "../utils/schedule";
import { useUndoToast } from "../hooks/useUndoToast";

function parseChecklistJson(raw: string | null | undefined): ListChecklistItemDto[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x) => x && typeof x.text === "string" && x.text.trim().length > 0)
      .map((x, idx) => ({
        sync_id: typeof x.sync_id === "string" && x.sync_id ? x.sync_id : crypto.randomUUID(),
        text: String(x.text),
        is_checked: Boolean(x.is_checked),
        order_index: typeof x.order_index === "number" ? x.order_index : idx,
      }))
      .sort((a, b) => a.order_index - b.order_index);
  } catch {
    return [];
  }
}

function serializeChecklistJson(items: ListChecklistItemDto[]): string {
  const normalized = items
    .filter((i) => i.text.trim().length > 0)
    .map((i, idx) => ({
      sync_id: i.sync_id || crypto.randomUUID(),
      text: i.text.trim(),
      is_checked: Boolean(i.is_checked),
      order_index: idx,
    }));
  return JSON.stringify(normalized);
}

const NOTE_COLORS = [
  "#1e293b",
  "#1e3a8a",
  "#064e3b",
  "#78350f",
  "#701a75",
  "#7f1d1d",
  "#fef3c7",
  "#ffffff",
];

function isLightHex(hex: string | null): boolean {
  if (!hex || !hex.startsWith("#") || hex.length !== 7) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.55;
}

export default function ListsView({
  tags,
  lang,
  syncVersion = 0,
}: {
  tags: TagDto[];
  lang: LangCode;
  syncVersion?: number;
}) {
  const t = TRANSLATIONS[lang];
  const [lists, setLists] = useState<ListDto[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterTag, setFilterTag] = useState("");
  const [editing, setEditing] = useState<ListDto | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [tag, setTag] = useState("");
  const [bgColor, setBgColor] = useState("#1e293b");
  const [isPinned, setIsPinned] = useState(false);
  const [isArchived, setIsArchived] = useState(false);
  const [checklistItems, setChecklistItems] = useState<ListChecklistItemDto[]>([]);
  const [showChecklistSection, setShowChecklistSection] = useState(false);
  const [newCheckItem, setNewCheckItem] = useState("");

  const { undoItem, showUndo, clearUndo } = useUndoToast();

  const editor = useEditor({
    extensions: [
      StarterKit,
      UnderlineExt,
      TextStyle,
      Color,
    ],
    content: "",
  });

  const loadLists = async () => {
    try {
      const data = await invoke<ListDto[]>("get_lists", {
        includeArchived: showArchived,
      });
      setLists(data);
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  useEffect(() => {
    loadLists();
  }, [showArchived, syncVersion]);

  const sanitizedById = useMemo(() => {
    const out: Record<string, string> = {};
    for (const item of lists) {
      out[item.sync_id] = DOMPurify.sanitize(item.content || "");
    }
    return out;
  }, [lists]);

  const openEditor = (item: ListDto | null) => {
    if (item) {
      setEditing(item);
      setIsNew(false);
      setName(item.name);
      setTag(item.tag ?? "");
      setBgColor(item.background_color || "#1e293b");
      setIsPinned(item.is_pinned);
      setIsArchived(item.is_archived);
      const parsedChecklist = parseChecklistJson(item.checklist_json);
      setChecklistItems(parsedChecklist);
      setShowChecklistSection(parsedChecklist.length > 0);
      setNewCheckItem("");
      editor?.commands.setContent(DOMPurify.sanitize(item.content || ""));
    } else {
      setEditing(null);
      setIsNew(true);
      setName("");
      setTag("");
      setBgColor("#1e293b");
      setIsPinned(false);
      setIsArchived(false);
      setChecklistItems([]);
      setShowChecklistSection(false);
      setNewCheckItem("");
      editor?.commands.setContent("");
    }
  };

  const closeAndSave = async () => {
    const rawHtml = editor?.getHTML() ?? "";
    const sanitizedHtml = DOMPurify.sanitize(rawHtml);
    const plainText = editor?.getText().trim() ?? "";
    const pendingCheck = newCheckItem.trim();
    const finalChecklist = pendingCheck
      ? [
          ...checklistItems,
          {
            sync_id: crypto.randomUUID(),
            text: pendingCheck,
            is_checked: false,
            order_index: checklistItems.length,
          },
        ]
      : checklistItems;

    if (!name.trim() && !plainText && finalChecklist.length === 0 && isNew) {
      setIsNew(false);
      setEditing(null);
      return;
    }

    try {
      await invoke("upsert_list", {
        input: {
          sync_id: editing?.sync_id ?? null,
          name: name.trim() || "Sem título",
          content: sanitizedHtml,
          tag: tag.trim() || null,
          background_color: bgColor,
          is_pinned: isPinned,
          is_archived: isArchived,
          checklist_json: serializeChecklistJson(finalChecklist),
        },
      });
      setEditing(null);
      setIsNew(false);
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleToggleCardChecklistItem = async (
    item: ListDto,
    checkSyncId: string
  ) => {
    const parsed = parseChecklistJson(item.checklist_json).map((c) =>
      c.sync_id === checkSyncId ? { ...c, is_checked: !c.is_checked } : c
    );
    try {
      await invoke("upsert_list", {
        input: {
          sync_id: item.sync_id,
          name: item.name,
          content: item.content,
          tag: item.tag,
          background_color: item.background_color,
          is_pinned: item.is_pinned,
          is_archived: item.is_archived,
          checklist_json: serializeChecklistJson(parsed),
        },
      });
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleAddCheckItems = () => {
    const lines = newCheckItem
      .split("\n")
      .map((s) => s.replace(/^[-*]\s*\[[ xX]?\]\s*/, "").trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setChecklistItems((prev) => [
      ...prev,
      ...lines.map((line, i) => ({
        sync_id: crypto.randomUUID(),
        text: line,
        is_checked: false,
        order_index: prev.length + i,
      })),
    ]);
    setNewCheckItem("");
  };

  const handleDelete = async (item: ListDto) => {
    try {
      await invoke("delete_list", { syncId: item.sync_id });
      setEditing(null);
      setIsNew(false);
      showUndo({ syncId: item.sync_id, label: item.name });
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleUndoDelete = async () => {
    if (!undoItem) return;
    try {
      await invoke("restore_deleted", {
        entityType: "list",
        syncId: undoItem.syncId,
      });
      clearUndo();
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const listTags = tags.filter((tg) => tg.type === "L");
  const filteredLists = useMemo(() => {
    return lists.filter((item) => {
      if (filterTag && (item.tag || "").toLowerCase() !== filterTag.toLowerCase()) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const plain = (item.content || "").replace(/<[^>]+>/g, " ").toLowerCase();
        const checklistText = parseChecklistJson(item.checklist_json)
          .map((c) => c.text.toLowerCase())
          .join(" ");
        if (
          !item.name.toLowerCase().includes(q) &&
          !plain.includes(q) &&
          !checklistText.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [lists, filterTag, searchQuery]);

  const isUnfiltered = !filterTag && !searchQuery.trim();
  const handleMoveList = async (index: number, direction: -1 | 1) => {
    const nextOrder = swapSyncIdOrder(
      filteredLists.map((l) => l.sync_id),
      index,
      direction
    );
    if (!nextOrder) return;
    try {
      await invoke("reorder_entities", {
        entityType: "list",
        orderedSyncIds: nextOrder,
      });
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };
  const isEditorOpen = isNew || editing !== null;
  const editorLight = isLightHex(bgColor);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">{t.lists}</h2>
          <p className="text-sm text-slate-400">
            Notas com formatação HTML compatível com a app Android
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900"
            />
            {t.showArchived}
          </label>
          <button
            onClick={() => openEditor(null)}
            className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            {t.newNote}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="text-red-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.search}
            className="w-full rounded-xl bg-slate-900 border border-slate-800 pl-9 pr-3 py-2 text-xs text-white"
          />
        </div>
        <select
          value={filterTag}
          onChange={(e) => setFilterTag(e.target.value)}
          className="rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-white"
        >
          <option value="">{t.allTags}</option>
          {listTags.map((tg) => (
            <option key={tg.sync_id} value={tg.name}>
              {tg.name}
            </option>
          ))}
        </select>
      </div>

      {filteredLists.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma nota encontrada.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredLists.map((item, idx) => {
            const bg = item.background_color || "#1e293b";
            const light = isLightHex(bg);
            const canMoveUp =
              isUnfiltered &&
              idx > 0 &&
              filteredLists[idx - 1].is_archived === item.is_archived &&
              filteredLists[idx - 1].is_pinned === item.is_pinned;
            const canMoveDown =
              isUnfiltered &&
              idx < filteredLists.length - 1 &&
              filteredLists[idx + 1].is_archived === item.is_archived &&
              filteredLists[idx + 1].is_pinned === item.is_pinned;
            return (
              <div
                key={item.sync_id}
                onClick={() => openEditor(item)}
                style={{ backgroundColor: bg }}
                className={`rounded-2xl border border-slate-700/60 p-4 cursor-pointer hover:ring-2 hover:ring-indigo-500/60 transition flex flex-col justify-between gap-3 ${
                  light ? "text-slate-900" : "note-card-dark text-slate-100"
                } ${item.is_archived ? "opacity-65" : ""}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-base line-clamp-1">
                      {item.name}
                    </h3>
                    <div className="flex items-center gap-0.5 shrink-0">
                      {canMoveUp && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveList(idx, -1);
                          }}
                          title={t.moveUp}
                          className="p-1 rounded opacity-60 hover:opacity-100"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canMoveDown && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveList(idx, 1);
                          }}
                          title={t.moveDown}
                          className="p-1 rounded opacity-60 hover:opacity-100"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {item.is_pinned && !item.is_archived && (
                        <Pin className="w-4 h-4 shrink-0 text-amber-400 fill-amber-400" />
                      )}
                    </div>
                  </div>
                  <div
                    className={`text-xs line-clamp-5 prose prose-sm max-w-none ${
                      light ? "text-slate-700" : "text-slate-300"
                    }`}
                    dangerouslySetInnerHTML={{
                      __html: sanitizedById[item.sync_id] ?? "",
                    }}
                  />
                  {(() => {
                    const cardChecklist = parseChecklistJson(item.checklist_json);
                    if (cardChecklist.length === 0) return null;
                    const doneCount = cardChecklist.filter((c) => c.is_checked).length;
                    return (
                      <div className="space-y-1 pt-1 border-t border-current/10">
                        <div
                          className={`text-[10px] font-semibold ${
                            light ? "text-slate-600" : "text-slate-300"
                          }`}
                        >
                          Checklist ({doneCount}/{cardChecklist.length})
                        </div>
                        {cardChecklist.slice(0, 5).map((ci) => (
                          <div
                            key={ci.sync_id}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleCardChecklistItem(item, ci.sync_id);
                            }}
                            className="flex items-center gap-1.5 text-xs hover:opacity-90"
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                                ci.is_checked
                                  ? "bg-emerald-600 border-emerald-500 text-white"
                                  : light
                                  ? "border-slate-500"
                                  : "border-slate-400"
                              }`}
                            >
                              {ci.is_checked && <Check className="w-2.5 h-2.5" />}
                            </span>
                            <span
                              className={`truncate ${
                                ci.is_checked ? "line-through opacity-60" : ""
                              }`}
                            >
                              {ci.text}
                            </span>
                          </div>
                        ))}
                        {cardChecklist.length > 5 && (
                          <div className="text-[10px] opacity-70">
                            +{cardChecklist.length - 5} item(ns)
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {item.tag && (() => {
                  const tagBg = getTagColor(tags, item.tag, "L");
                  return (
                    <div>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                        style={{ backgroundColor: tagBg, color: getContrastTextColor(tagBg) }}
                      >
                        {item.tag}
                      </span>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {undoItem && (
        <div className="fixed bottom-6 right-6 z-40 flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-xs text-white shadow-xl">
          <span>
            "{undoItem.label}" — {t.deletedNotice}
          </span>
          <button
            onClick={handleUndoDelete}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1 font-medium text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t.undo}
          </button>
        </div>
      )}

      {isEditorOpen && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div
            style={{ backgroundColor: bgColor }}
            className={`max-w-2xl w-full rounded-2xl border border-slate-700 p-6 space-y-4 shadow-2xl ${
              editorLight ? "text-slate-900" : "note-card-dark text-slate-100"
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Título da nota"
                className={`flex-1 bg-transparent text-lg font-bold focus:outline-none ${
                  editorLight ? "placeholder:text-slate-500" : "placeholder:text-slate-400"
                }`}
              />
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setIsPinned(!isPinned)}
                  title="Afixar"
                  className={`p-2 rounded-lg ${
                    isPinned ? "text-amber-500" : "opacity-70 hover:opacity-100"
                  }`}
                >
                  <Pin className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setIsArchived(!isArchived)}
                  title={isArchived ? "Desarquivar" : "Arquivar"}
                  className="p-2 rounded-lg opacity-70 hover:opacity-100"
                >
                  <Archive className="w-4 h-4" />
                </button>
                {editing && (
                  <button
                    onClick={() => handleDelete(editing)}
                    title={t.delete}
                    className="p-2 rounded-lg text-red-500 hover:bg-red-500/10"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  onClick={closeAndSave}
                  title="Guardar e fechar"
                  className="p-2 rounded-lg opacity-70 hover:opacity-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Formatting & Color Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-y border-current/10">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleBold().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("bold") ? "bg-black/20" : ""
                  }`}
                  title="Negrito"
                >
                  <Bold className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleItalic().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("italic") ? "bg-black/20" : ""
                  }`}
                  title="Itálico"
                >
                  <Italic className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleUnderline().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("underline") ? "bg-black/20" : ""
                  }`}
                  title="Sublinhado"
                >
                  <Underline className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    editor?.chain().focus().toggleHeading({ level: 1 }).run()
                  }
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("heading", { level: 1 }) ? "bg-black/20" : ""
                  }`}
                  title="Título H1"
                >
                  <Heading1 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    editor?.chain().focus().toggleHeading({ level: 2 }).run()
                  }
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("heading", { level: 2 }) ? "bg-black/20" : ""
                  }`}
                  title="Subtítulo H2"
                >
                  <Heading2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    editor?.chain().focus().toggleHeading({ level: 3 }).run()
                  }
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("heading", { level: 3 }) ? "bg-black/20" : ""
                  }`}
                  title="Subtítulo H3"
                >
                  <Heading3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleBulletList().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("bulletList") ? "bg-black/20" : ""
                  }`}
                  title="Lista"
                >
                  <List className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleOrderedList().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("orderedList") ? "bg-black/20" : ""
                  }`}
                  title="Lista numerada"
                >
                  <ListOrdered className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleBlockquote().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("blockquote") ? "bg-black/20" : ""
                  }`}
                  title="Citação / Destaque"
                >
                  <Quote className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("codeBlock") ? "bg-black/20" : ""
                  }`}
                  title="Bloco de código"
                >
                  <Code className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().setHorizontalRule().run()}
                  className="p-1.5 rounded-lg hover:bg-black/10"
                  title="Separador"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowChecklistSection((s) => !s)}
                  className={`p-1.5 rounded-lg hover:bg-black/10 flex items-center gap-1 text-xs font-medium ${
                    showChecklistSection ? "bg-indigo-600/30 ring-1 ring-indigo-400/50" : ""
                  }`}
                  title="Checklist estilo Notion"
                >
                  <CheckSquare className="w-4 h-4" />
                  <span className="hidden sm:inline">Checklist</span>
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().toggleStrike().run()}
                  className={`p-1.5 rounded-lg hover:bg-black/10 ${
                    editor?.isActive("strike") ? "bg-black/20" : ""
                  }`}
                  title="Rasurado"
                >
                  <Strikethrough className="w-4 h-4" />
                </button>
                <input
                  type="color"
                  title="Cor do texto"
                  onChange={(e) =>
                    editor?.chain().focus().setColor(e.target.value).run()
                  }
                  className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent p-0"
                />
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().undo().run()}
                  className="p-1.5 rounded-lg hover:bg-black/10"
                  title="Desfazer"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => editor?.chain().focus().redo().run()}
                  className="p-1.5 rounded-lg hover:bg-black/10"
                  title="Refazer"
                >
                  <Redo2 className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {NOTE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setBgColor(c)}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border ${
                      bgColor === c
                        ? "border-indigo-500 ring-2 ring-indigo-500"
                        : "border-slate-500/50"
                    }`}
                  />
                ))}
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  title="Cor personalizada do cartão"
                  className="w-6 h-6 rounded-full cursor-pointer border border-slate-500/50 p-0 bg-transparent"
                />
              </div>
            </div>

            <div className="min-h-[180px] max-h-[300px] overflow-y-auto text-sm leading-relaxed">
              <EditorContent editor={editor} />
            </div>

            {showChecklistSection && (
              <div className="rounded-xl border border-current/15 bg-black/10 p-3 space-y-2 max-h-56 overflow-y-auto">
                <div className="flex items-center justify-between text-xs font-semibold opacity-90">
                  <span>
                    Checklist ({checklistItems.filter((c) => c.is_checked).length}/
                    {checklistItems.length})
                  </span>
                  {checklistItems.some((c) => c.is_checked) && (
                    <button
                      type="button"
                      onClick={() =>
                        setChecklistItems((prev) => prev.filter((c) => !c.is_checked))
                      }
                      className="text-[11px] opacity-75 hover:opacity-100 underline"
                    >
                      Limpar concluídos
                    </button>
                  )}
                </div>

                {checklistItems.map((ci, idx) => (
                  <div key={ci.sync_id} className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setChecklistItems((prev) =>
                          prev.map((x) =>
                            x.sync_id === ci.sync_id
                              ? { ...x, is_checked: !x.is_checked }
                              : x
                          )
                        )
                      }
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        ci.is_checked
                          ? "bg-emerald-600 border-emerald-500 text-white"
                          : editorLight
                          ? "border-slate-500"
                          : "border-slate-400"
                      }`}
                    >
                      {ci.is_checked && <Check className="w-3 h-3" />}
                    </button>
                    <input
                      value={ci.text}
                      onChange={(e) =>
                        setChecklistItems((prev) =>
                          prev.map((x) =>
                            x.sync_id === ci.sync_id ? { ...x, text: e.target.value } : x
                          )
                        )
                      }
                      className={`flex-1 bg-transparent text-xs focus:outline-none border-b border-transparent focus:border-indigo-400/50 py-0.5 ${
                        ci.is_checked ? "line-through opacity-60" : ""
                      }`}
                    />
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setChecklistItems((prev) => {
                            const next = [...prev];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            return next;
                          })
                        }
                        className="p-0.5 opacity-60 hover:opacity-100"
                        title={t.moveUp}
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                    )}
                    {idx < checklistItems.length - 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setChecklistItems((prev) => {
                            const next = [...prev];
                            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                            return next;
                          })
                        }
                        className="p-0.5 opacity-60 hover:opacity-100"
                        title={t.moveDown}
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setChecklistItems((prev) =>
                          prev.filter((x) => x.sync_id !== ci.sync_id)
                        )
                      }
                      className="p-0.5 opacity-60 hover:text-red-400 hover:opacity-100"
                      title={t.delete}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}

                <div className="flex items-center gap-2 pt-1">
                  <input
                    value={newCheckItem}
                    onChange={(e) => setNewCheckItem(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCheckItems();
                      }
                    }}
                    placeholder="+ Adicionar item à checklist (Enter para guardar)"
                    className={`flex-1 bg-black/15 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none ${
                      editorLight ? "placeholder:text-slate-500" : "placeholder:text-slate-400"
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleAddCheckItems}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-xs font-medium text-white"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-current/10">
              <div>
                <input
                  list="list-tags-list"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Tag (opcional)"
                  className="bg-black/10 rounded-lg px-3 py-1.5 text-xs focus:outline-none"
                />
                <datalist id="list-tags-list">
                  {listTags.map((tg) => (
                    <option key={tg.sync_id} value={tg.name} />
                  ))}
                </datalist>
              </div>
              <button
                onClick={closeAndSave}
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
              >
                {t.save}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
