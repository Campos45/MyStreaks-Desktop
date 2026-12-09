import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import {
  Upload,
  Download,
  Lock,
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Power,
} from "lucide-react";
import type { ImportSummary, TagDto } from "../types";

export default function SettingsView({
  tags,
  onImported,
  onLock,
}: {
  tags: TagDto[];
  onImported: () => Promise<void>;
  onLock: () => Promise<void>;
}) {
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmNewPw, setConfirmNewPw] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);
  const [changingPw, setChangingPw] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  useEffect(() => {
    isEnabled()
      .then(setAutostart)
      .catch(() => {});
  }, []);

  const handleToggleAutostart = async () => {
    try {
      if (autostart) {
        await disable();
        setAutostart(false);
      } else {
        await enable();
        setAutostart(true);
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleExportJson = async () => {
    setError(null);
    setExportMsg(null);
    try {
      const target = await save({
        defaultPath: "MyStreaks_Backup.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!target) return;
      await invoke("export_android_backup", { filePath: target });
      setExportMsg("Backup JSON exportado com sucesso!");
    } catch (err) {
      setError(String(err));
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    setPwError(null);
    if (newPw.length < 8) {
      setPwError("A nova password deve ter pelo menos 8 caracteres.");
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwError("As novas passwords não coincidem.");
      return;
    }
    setChangingPw(true);
    try {
      await invoke("change_master_password", {
        currentPassword: currentPw,
        newPassword: newPw,
      });
      setCurrentPw("");
      setNewPw("");
      setConfirmNewPw("");
      setPwMsg("Master Password alterada com sucesso.");
    } catch (err) {
      setPwError(String(err));
    } finally {
      setChangingPw(false);
    }
  };

  const handleImportJson = async () => {
    setError(null);
    setSummary(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "MyStreaks Backup JSON", extensions: ["json"] }],
      });
      if (!selected || Array.isArray(selected)) return;

      setImporting(true);
      const res = await invoke<ImportSummary>("import_android_backup", {
        filePath: selected,
      });
      setSummary(res);
      await onImported();
    } catch (err) {
      setError(String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-2xl font-bold text-white">Definições</h2>
        <p className="text-sm text-slate-400">
          Importação de backup Android, tags e segurança do cofre
        </p>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="font-semibold text-white">Importar Backup Android (.json)</h3>
        <p className="text-xs text-slate-400">
          Importa o ficheiro <code>MyStreaks_Backup.json</code> gerado na app Android.
          Os registos recebem <code>sync_id</code> determinísticos para evitar duplicados quando
          ligares a sincronização na Fase 2.
        </p>

        <div className="flex flex-wrap gap-2.5">
          <button
            onClick={handleImportJson}
            disabled={importing}
            className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Upload className="w-4 h-4" />
            {importing ? "A importar..." : "Importar JSON"}
          </button>
          <button
            onClick={handleExportJson}
            className="flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-sm font-medium text-white transition"
          >
            <Download className="w-4 h-4" />
            Exportar JSON
          </button>
        </div>

        {exportMsg && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{exportMsg}</span>
          </div>
        )}

        {summary && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              Importação concluída: <strong>{summary.streaks}</strong> streaks,{" "}
              <strong>{summary.tasks}</strong> tarefas, <strong>{summary.lists}</strong> notas,{" "}
              <strong>{summary.diary_entries}</strong> entradas de diário e{" "}
              <strong>{summary.tags}</strong> tags.
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="font-semibold text-white">Tags ({tags.length})</h3>
        {tags.length === 0 ? (
          <p className="text-xs text-slate-500">Sem tags registadas.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((t) => (
              <span
                key={t.sync_id}
                className="text-xs px-2.5 py-1 rounded-lg text-white font-medium"
                style={{ backgroundColor: t.color || "#64748b" }}
              >
                {t.name} ({t.type})
              </span>
            ))}
          </div>
        )}
      </div>

      <form
        onSubmit={handleChangePassword}
        className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
      >
        <div className="flex items-center gap-2 text-white font-semibold">
          <KeyRound className="w-4 h-4 text-indigo-400" />
          <h3>Alterar Master Password</h3>
        </div>

        {pwMsg && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-2.5 text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{pwMsg}</span>
          </div>
        )}
        {pwError && (
          <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{pwError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="password"
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
            placeholder="Password atual"
            className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
            required
          />
          <input
            type="password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder="Nova password (8+)"
            className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
            required
          />
          <input
            type="password"
            value={confirmNewPw}
            onChange={(e) => setConfirmNewPw(e.target.value)}
            placeholder="Confirmar nova"
            className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
            required
          />
        </div>

        <button
          type="submit"
          disabled={changingPw}
          className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white transition"
        >
          {changingPw ? "A atualizar..." : "Atualizar Master Password"}
        </button>
      </form>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Power className="w-4 h-4 text-indigo-400" />
          <div>
            <h3 className="font-semibold text-white">Arrancar com o Sistema</h3>
            <p className="text-xs text-slate-400">
              Inicia na System Tray no login para disparar notificações de Streaks e Tarefas.
            </p>
          </div>
        </div>
        <button
          onClick={handleToggleAutostart}
          className={`px-4 py-2 rounded-xl text-xs font-medium transition ${
            autostart
              ? "bg-emerald-600 hover:bg-emerald-500 text-white"
              : "bg-slate-800 hover:bg-slate-700 text-slate-300"
          }`}
        >
          {autostart ? "Ativado" : "Desativado"}
        </button>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-white">Segurança do Cofre</h3>
          <p className="text-xs text-slate-400">
            Limpa a chave em cache do Cofre do SO e exige a Master Password novamente.
          </p>
        </div>
        <button
          onClick={onLock}
          className="flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-medium text-white transition"
        >
          <Lock className="w-4 h-4" />
          Bloquear Agora
        </button>
      </div>
    </div>
  );
}
