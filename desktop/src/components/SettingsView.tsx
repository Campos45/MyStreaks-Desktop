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
  Cloud,
  RefreshCw,
  HardDrive,
  LogOut,
  Trophy,
  History,
  Sun,
  Moon,
  Globe,
  X,
} from "lucide-react";
import { LANGUAGES, TRANSLATIONS, type LangCode } from "../i18n";
import type {
  AppLogDto,
  BackupSlotDto,
  ImportSummary,
  MedalDto,
  SyncConfigDto,
  SyncResultDto,
  TagDto,
} from "../types";

export default function SettingsView({
  tags,
  onImported,
  onLock,
  darkMode,
  onToggleDarkMode,
  lang,
  onChangeLang,
}: {
  tags: TagDto[];
  onImported: () => Promise<void>;
  onLock: () => Promise<void>;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  lang: LangCode;
  onChangeLang: (l: LangCode) => void;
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

  const [syncCfg, setSyncCfg] = useState<SyncConfigDto | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [oauthPending, setOauthPending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [backupSlots, setBackupSlots] = useState<BackupSlotDto[]>([]);
  const [medals, setMedals] = useState<MedalDto[] | null>(null);
  const [logs, setLogs] = useState<AppLogDto[] | null>(null);

  const t = TRANSLATIONS[lang];

  const openMedals = async () => {
    const data = await invoke<MedalDto[]>("get_medals");
    setMedals(data);
  };

  const openLogs = async () => {
    const data = await invoke<AppLogDto[]>("get_app_logs");
    setLogs(data);
  };

  const loadSyncState = async () => {
    try {
      const cfg = await invoke<SyncConfigDto>("get_sync_config");
      setSyncCfg(cfg);
      setServerUrl(cfg.server_url);
      if (cfg.google_client_id) setGoogleClientId(cfg.google_client_id);
      if (cfg.is_authenticated) {
        const slots = await invoke<BackupSlotDto[]>("get_server_backup_status");
        setBackupSlots(slots);
      } else {
        setBackupSlots([]);
      }
    } catch {
      // Offline or unconfigured
    }
  };

  useEffect(() => {
    isEnabled()
      .then(setAutostart)
      .catch(() => {});
    loadSyncState();
  }, []);

  const handleGoogleOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSyncMsg(null);
    setOauthPending(true);
    try {
      const cfg = await invoke<SyncConfigDto>("login_google_oauth", {
        serverUrl,
        googleClientId,
        googleClientSecret: googleClientSecret.trim() || null,
        deviceName: navigator.platform || "Desktop",
      });
      setSyncCfg(cfg);
      setGoogleClientSecret("");
      setSyncMsg(`Autenticado como ${cfg.email}`);
      await loadSyncState();
    } catch (err) {
      setError(String(err));
    } finally {
      setOauthPending(false);
    }
  };

  const handleLogoutSync = async () => {
    await invoke("logout_sync");
    setSyncMsg("Sessão desligada.");
    await loadSyncState();
  };

  const handleSyncNow = async () => {
    setError(null);
    setSyncMsg(null);
    setSyncing(true);
    try {
      await invoke("save_server_url", { serverUrl });
      const res = await invoke<SyncResultDto>("sync_now");
      setSyncMsg(
        `Sync concluído: ${res.pushed} enviados, ${res.pulled} recebidos, ${res.conflicts_created} conflito(s).`
      );
      await onImported();
      await loadSyncState();
    } catch (err) {
      setError(String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleRunServerBackup = async () => {
    setError(null);
    try {
      await invoke("trigger_server_backup");
      await loadSyncState();
      setSyncMsg("Backup rotativo (3 ficheiros SHA-256) executado no servidor.");
    } catch (err) {
      setError(String(err));
    }
  };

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
        <h2 className="text-2xl font-bold text-white">{t.settings}</h2>
        <p className="text-sm text-slate-400">
          Sincronização, aparência, medalhas, backup e segurança do cofre
        </p>
      </div>

      {/* Appearance, Language, Medals & Logs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {darkMode ? (
              <Moon className="w-4 h-4 text-indigo-400" />
            ) : (
              <Sun className="w-4 h-4 text-amber-500" />
            )}
            <span className="text-sm font-medium text-white">{t.theme}</span>
          </div>
          <button
            onClick={onToggleDarkMode}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
          >
            {darkMode ? "Escuro" : "Claro"}
          </button>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Globe className="w-4 h-4 text-indigo-400" />
            <span className="text-sm font-medium text-white">{t.language}</span>
          </div>
          <select
            value={lang}
            onChange={(e) => onChangeLang(e.target.value as LangCode)}
            className="rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-white"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={openMedals}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-amber-500/50 p-4 flex items-center gap-3 text-left transition"
        >
          <Trophy className="w-5 h-5 text-amber-400" />
          <div>
            <div className="text-sm font-semibold text-white">{t.medals}</div>
            <div className="text-xs text-slate-400">Ver conquistas desbloqueadas</div>
          </div>
        </button>

        <button
          onClick={openLogs}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-indigo-500/50 p-4 flex items-center gap-3 text-left transition"
        >
          <History className="w-5 h-5 text-indigo-400" />
          <div>
            <div className="text-sm font-semibold text-white">{t.logs}</div>
            <div className="text-xs text-slate-400">Histórico de ações recentes</div>
          </div>
        </button>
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

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-white font-semibold">
            <Cloud className="w-4 h-4 text-indigo-400" />
            <h3>Sincronização E2EE (CasaOS / Tailscale)</h3>
          </div>
          {syncCfg?.is_authenticated && (
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
              {syncCfg.email} • rev {syncCfg.last_revision}
            </span>
          )}
        </div>

        <form onSubmit={handleGoogleOAuth} className="space-y-2.5">
          <input
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="URL Tailscale (ex: http://100.x.y.z:8443)"
            className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
            required
          />
          {!syncCfg?.is_authenticated && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={googleClientId}
                  onChange={(e) => setGoogleClientId(e.target.value)}
                  placeholder="Google Client ID (Desktop OAuth)"
                  className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  required
                />
                <input
                  type="password"
                  value={googleClientSecret}
                  onChange={(e) => setGoogleClientSecret(e.target.value)}
                  placeholder="Client Secret (se exigido pela Google)"
                  className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={oauthPending}
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
              >
                {oauthPending
                  ? "A aguardar login no browser..."
                  : "Entrar com Google (Browser)"}
              </button>
            </>
          )}
        </form>

        {syncCfg?.is_authenticated && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleSyncNow}
                disabled={syncing}
                className="flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "A sincronizar..." : "Sincronizar Agora"}
              </button>
              <button
                onClick={handleRunServerBackup}
                className="flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-medium text-white"
              >
                <HardDrive className="w-3.5 h-3.5" />
                Forçar Backup no Servidor
              </button>
              <button
                onClick={handleLogoutSync}
                className="flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-red-900/50 px-3 py-2 text-xs font-medium text-slate-300 hover:text-red-200"
              >
                <LogOut className="w-3.5 h-3.5" />
                Desligar Conta
              </button>
            </div>

            {backupSlots.length > 0 && (
              <div className="grid grid-cols-3 gap-2 pt-1">
                {backupSlots.map((slot) => (
                  <div
                    key={slot.slot}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 text-[11px]"
                  >
                    <div className="font-semibold text-white">Backup #{slot.slot}</div>
                    <div className={slot.sha256Valid ? "text-emerald-400" : "text-slate-500"}>
                      {slot.exists
                        ? slot.sha256Valid
                          ? `SHA-256 OK (${Math.round(slot.sizeBytes / 1024)} KB)`
                          : "SHA-256 Inválido"
                        : "Vazio"}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {syncMsg && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-2.5 text-xs text-emerald-300">
            {syncMsg}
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

      {medals && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-2xl w-full max-h-[85vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white font-semibold">
                <Trophy className="w-5 h-5 text-amber-400" />
                <h3>{t.medals}</h3>
              </div>
              <button onClick={() => setMedals(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
              {medals.map((m) => (
                <div
                  key={m.title}
                  className={`rounded-xl border p-3.5 flex items-center gap-3 ${
                    m.unlocked
                      ? "border-amber-500/40 bg-amber-500/10"
                      : "border-slate-800 bg-slate-950/50 opacity-50"
                  }`}
                >
                  <span className="text-2xl">{m.icon}</span>
                  <div>
                    <div className="text-sm font-semibold text-white">{m.title}</div>
                    <div className="text-xs text-slate-400">{m.description}</div>
                    {m.detail && (
                      <div className="text-[11px] text-amber-300 mt-0.5">{m.detail}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {logs && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-2xl w-full max-h-[85vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white font-semibold">
                <History className="w-5 h-5 text-indigo-400" />
                <h3>{t.logs}</h3>
              </div>
              <button onClick={() => setLogs(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-2">
              {logs.length === 0 ? (
                <p className="text-xs text-slate-500">Sem logs registados ainda.</p>
              ) : (
                logs.map((l) => (
                  <div
                    key={l.sync_id}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-indigo-300 mr-2">
                        {l.type}
                      </span>
                      <span className="text-slate-200">{l.message}</span>
                    </div>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      {new Date(l.created_at).toLocaleString("pt-PT")}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
