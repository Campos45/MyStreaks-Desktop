import { useEffect, useState } from "react";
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
  Heading1,
  Heading2,
  Undo2,
  Redo2,
  RotateCcw,
  X,
} from "lucide-react";
import { TRANSLATIONS, type LangCode } from "../i18n";
import type { ListDto, TagDto } from "../types";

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
}: {
  tags: TagDto[];
  lang: LangCode;
}) {
  const t = TRANSLATIONS[lang];
  const [lists, setLists] = useState<ListDto[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<ListDto | null>(null);
  const [isNew, setIsNew] = useState(false);

  const [name, setName] = useState("");
  const [tag, setTag] = useState("");
  const [bgColor, setBgColor] = useState("#1e293b");
  const [isPinned, setIsPinned] = useState(false);
  const [isArchived, setIsArchived] = useState(false);

  const [undoItem, setUndoItem] = useState<{ syncId: string; label: string } | null>(
    null
  );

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
    const data = await invoke<ListDto[]>("get_lists", {
      includeArchived: showArchived,
    });
    setLists(data);
  };

  useEffect(() => {
    loadLists();
  }, [showArchived]);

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
  };

  const handleDelete = async (item: ListDto) => {
    await invoke("delete_list", { syncId: item.sync_id });
    setEditing(null);
    setIsNew(false);
    setUndoItem({ syncId: item.sync_id, label: item.name });
    setTimeout(() => {
      setUndoItem((cur) => (cur?.syncId === item.sync_id ? null : cur));
    }, 6000);
    await loadLists();
  };

  const handleUndoDelete = async () => {
    if (!undoItem) return;
    await invoke("restore_deleted", {
      entityType: "list",
      syncId: undoItem.syncId,
    });
    setUndoItem(null);
    await loadLists();
  };

  const getTagColor = (tagName: string | null) => {
    if (!tagName) return "#64748b";
    const found = tags.find(
      (tg) => tg.name.toLowerCase() === tagName.toLowerCase() && tg.type === "L"
    );
    return found?.color || "#6366f1";
  };

  const listTags = tags.filter((tg) => tg.type === "L");
  const isEditorOpen = isNew || editing !== null;
  const editorLight = isLightHex(bgColor);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white">{t.lists} & Notas</h2>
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
            Mostrar arquivadas
          </label>
          <button
            onClick={() => openEditor(null)}
            className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" />
            Nova Nota
          </button>
        </div>
      </div>

      {lists.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-500">
          Nenhuma nota encontrada.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {lists.map((item) => {
            const bg = item.background_color || "#1e293b";
            const light = isLightHex(bg);
            return (
              <div
                key={item.sync_id}
                onClick={() => openEditor(item)}
                style={{ backgroundColor: bg }}
                className={`rounded-2xl border border-slate-700/60 p-4 cursor-pointer hover:ring-2 hover:ring-indigo-500/60 transition flex flex-col justify-between gap-3 ${
                  light ? "text-slate-900" : "text-slate-100"
                } ${item.is_archived ? "opacity-65" : ""}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-base line-clamp-1">
                      {item.name}
                    </h3>
                    {item.is_pinned && !item.is_archived && (
                      <Pin className="w-4 h-4 shrink-0 text-amber-400 fill-amber-400" />
                    )}
                  </div>
                  <div
                    className={`text-xs line-clamp-6 prose prose-sm max-w-none ${
                      light ? "text-slate-700" : "text-slate-300"
                    }`}
                    dangerouslySetInnerHTML={{
                      __html: DOMPurify.sanitize(item.content),
                    }}
                  />
                </div>

                {item.tag && (
                  <div>
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-md text-white font-medium"
                      style={{ backgroundColor: getTagColor(item.tag) }}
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
              editorLight ? "text-slate-900" : "text-slate-100"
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
