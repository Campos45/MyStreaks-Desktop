import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, X, Check } from "lucide-react";
import type { SyncConflictDto } from "../types";

export default function ConflictsModal({
  conflicts,
  onClose,
  onResolved,
}: {
  conflicts: SyncConflictDto[];
  onClose: () => void;
  onResolved: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(conflicts.map((c) => c.id))
  );
  const [saving, setSaving] = useState(false);

  const allSelected = conflicts.length > 0 && selected.size === conflicts.length;

  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(conflicts.map((c) => c.id)));
    }
  };

  const toggleOne = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApply = async () => {
    setSaving(true);
    try {
      const acceptedIds = conflicts
        .filter((c) => selected.has(c.id))
        .map((c) => c.id);
      const rejectedIds = conflicts
        .filter((c) => !selected.has(c.id))
        .map((c) => c.id);
      await invoke("resolve_sync_conflicts", { acceptedIds, rejectedIds });
      await onResolved();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const parsePreview = (raw: string | null, isRemote: boolean) => {
    if (!raw) return "—";
    try {
      const obj = JSON.parse(raw);
      const entity = isRemote ? obj.entity : obj;
      return JSON.stringify(entity, null, 2);
    } catch {
      return raw;
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
      <div className="max-w-3xl w-full max-h-[85vh] flex flex-col rounded-2xl border border-amber-500/40 bg-slate-900 shadow-2xl">
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-lg font-semibold text-white">
                Conflitos de Sincronização ({conflicts.length})
              </h3>
              <p className="text-xs text-slate-400">
                Marca as alterações remotas que queres aceitar. As desmarcadas mantêm a versão local deste PC.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-slate-800 bg-slate-950/50">
          <label className="flex items-center gap-2.5 text-sm font-medium text-white cursor-pointer">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="w-4 h-4 rounded border-slate-600 bg-slate-900"
            />
            Selecionar todas as alterações ({selected.size}/{conflicts.length})
          </label>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 flex-1">
          {conflicts.map((c) => {
            const checked = selected.has(c.id);
            return (
              <div
                key={c.id}
                className={`rounded-xl border p-4 space-y-3 transition ${
                  checked
                    ? "border-indigo-500/50 bg-indigo-950/15"
                    : "border-slate-800 bg-slate-950/40"
                }`}
              >
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOne(c.id)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-600 bg-slate-900"
                  />
                  <div className="flex-1">
                    <div className="text-sm font-semibold text-white">
                      {c.description}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {checked
                        ? "Ação: Aceitar alteração remota"
                        : "Ação: Manter versão local"}
                    </div>
                  </div>
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="font-semibold text-slate-400 mb-1">
                      Versão Local (PC)
                    </div>
                    <pre className="text-slate-300 overflow-x-auto max-h-28">
                      {parsePreview(c.local_value, false)}
                    </pre>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="font-semibold text-indigo-400 mb-1">
                      Versão Remota (Servidor)
                    </div>
                    <pre className="text-slate-300 overflow-x-auto max-h-28">
                      {parsePreview(c.remote_value, true)}
                    </pre>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="p-4 border-t border-slate-800 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-sm text-slate-400 hover:text-white"
          >
            Decidir depois
          </button>
          <button
            onClick={handleApply}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-medium text-white"
          >
            <Check className="w-4 h-4" />
            {saving ? "A aplicar..." : "Aplicar Escolhas"}
          </button>
        </div>
      </div>
    </div>
  );
}
