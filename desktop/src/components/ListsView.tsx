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
  Undo2,
  Redo2,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  X,
} from "lucide-react";
import { TRANSLATIONS, type LangCode } from "../i18n";
import type { ListDto, TagDto } from "../types";
import { getTagColor } from "../utils/tags";
import { swapSyncIdOrder } from "../utils/reorder";
import { useUndoToast } from "../hooks/useUndoToast";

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
      editor?.commands.setContent(DOMPurify.sanitize(item.content || ""));
    } else {
      setEditing(null);
      setIsNew(true);
      setName("");
      setTag("");
      setBgColor("#1e293b");
      setIsPinned(false);
      setIsArchived(false);
      editor?.commands.setContent("");
    }
  };

  const closeAndSave = async () => {
    const rawHtml = editor?.getHTML() ?? "";
    const sanitizedHtml = DOMPurify.sanitize(rawHtml);
    const plainText = editor?.getText().trim() ?? "";

    if (!name.trim() && !plainText && isNew) {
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
        },
      });
      setEditing(null);
      setIsNew(false);
      await loadLists();
    } catch (err) {
      setErrorMsg(String(err));
    }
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
        if (!item.name.toLowerCase().includes(q) && !plain.includes(q)) {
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
                    className={`text-xs line-clamp-6 prose prose-sm max-w-none ${
                      light ? "text-slate-700" : "text-slate-300"
                    }`}
                    dangerouslySetInnerHTML={{
                      __html: sanitizedById[item.sync_id] ?? "",
                    }}
                  />
                </div>

                {item.tag && (
                  <div>
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-md text-white font-medium"
                      style={{ backgroundColor: getTagColor(tags, item.tag, "L") }}
                    >
                      {item.tag}
                    </span>
                  </div>
                )}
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

            <div className="min-h-[240px] max-h-[380px] overflow-y-auto text-sm leading-relaxed">
              <EditorContent editor={editor} />
            </div>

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
