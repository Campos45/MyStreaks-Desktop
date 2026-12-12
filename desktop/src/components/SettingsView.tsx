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
  Plus,
  Pencil,
  Trash2,
  MonitorSmartphone,
  RotateCcw,
  Shield,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { DATE_LOCALES, LANGUAGES, TRANSLATIONS, type LangCode } from "../i18n";
import type {
  AppLogDto,
  BackupSlotDto,
  DeviceDto,
  ImportSummary,
  LocalCheckpointDto,
  MedalDto,
  PublicAuthConfig,
  SyncConfigDto,
  SyncResultDto,
  TagDto,
  TrashItemDto,
} from "../types";

export default function SettingsView({
  tags,
  onImported,
  onLock,
  darkMode,
  onToggleDarkMode,
  lang,
  onChangeLang,
  autoLockMinutes,
  onChangeAutoLockMinutes,
  onOpenAdoptKey,
  onOpenSyncPreview,
  onSessionChanged,
}: {
  tags: TagDto[];
  onImported: () => Promise<void>;
  onLock: () => Promise<void>;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  lang: LangCode;
  onChangeLang: (l: LangCode) => void;
  autoLockMinutes: number;
  onChangeAutoLockMinutes: (mins: number) => void;
  onOpenAdoptKey: () => void;
  onOpenSyncPreview: () => void;
  onSessionChanged: () => Promise<void>;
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
  const [autoUnlock, setAutoUnlock] = useState(true);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const [syncCfg, setSyncCfg] = useState<SyncConfigDto | null>(null);
  const [serverUrl, setServerUrl] = useState(
    () => localStorage.getItem("mystreaks_server_url") || import.meta.env.VITE_DEFAULT_SERVER_URL || ""
  );
  const [syncAuthMode, setSyncAuthMode] = useState<"google" | "local">("google");
  const [localUsername, setLocalUsername] = useState("");
  const [localPassword, setLocalPassword] = useState("");
  const [localIsRegister, setLocalIsRegister] = useState(false);
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [oauthPending, setOauthPending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [backupSlots, setBackupSlots] = useState<BackupSlotDto[]>([]);
  const [restoringSlot, setRestoringSlot] = useState<number | null>(null);
  const [checkpoints, setCheckpoints] = useState<LocalCheckpointDto[] | null>(null);
  const [restoringCheckpointId, setRestoringCheckpointId] = useState<string | null>(null);

  const [medals, setMedals] = useState<MedalDto[] | null>(null);
  const [logs, setLogs] = useState<AppLogDto[] | null>(null);
  const [devices, setDevices] = useState<DeviceDto[] | null>(null);
  const [trashItems, setTrashItems] = useState<TrashItemDto[] | null>(null);
  const [localRegistrationEnabled, setLocalRegistrationEnabled] = useState<boolean | null>(null);
  const [showDeleteAccountModal, setShowDeleteAccountModal] = useState(false);
  const [confirmDeleteAccountChecked, setConfirmDeleteAccountChecked] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Tag modal state
  const [showTagModal, setShowTagModal] = useState(false);
  const [editingTag, setEditingTag] = useState<TagDto | null>(null);
  const [tagName, setTagName] = useState("");
  const [tagColor, setTagColor] = useState("#6366f1");
  const [tagType, setTagType] = useState<"S" | "T" | "L">("T");

  const t = TRANSLATIONS[lang];
  const locale = DATE_LOCALES[lang];

  const openMedals = async () => {
    const data = await invoke<MedalDto[]>("get_medals");
    setMedals(data);
  };

  const openLogs = async () => {
    const data = await invoke<AppLogDto[]>("get_app_logs");
    setLogs(data);
  };

  const openDevices = async () => {
    setError(null);
    try {
      const list = await invoke<DeviceDto[]>("list_devices");
      setDevices(list);
    } catch (err) {
      setError(String(err));
    }
  };

  const openTrash = async () => {
    const items = await invoke<TrashItemDto[]>("get_trash_items");
    setTrashItems(items);
  };

  const loadSyncState = async () => {
    try {
      const [cfg, au] = await Promise.all([
        invoke<SyncConfigDto>("get_sync_config"),
        invoke<boolean>("get_auto_unlock_enabled").catch(() => true),
      ]);
      setSyncCfg(cfg);
      setAutoUnlock(au);
      if (cfg.server_url) {
        setServerUrl(cfg.server_url);
        localStorage.setItem("mystreaks_server_url", cfg.server_url);
      }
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
    setSyncError(null);
    setSyncMsg(null);
    if (!serverUrl.trim()) {
      setSyncError("Indica o URL do servidor CasaOS/Tailscale.");
      return;
    }
    localStorage.setItem("mystreaks_server_url", serverUrl.trim());
    setOauthPending(true);
    try {
      const cfg = await invoke<SyncConfigDto>("login_google_oauth", {
        serverUrl,
        googleClientId: googleClientId.trim() || null,
        googleClientSecret: googleClientSecret.trim() || null,
        deviceName: `MyStreaks Desktop (${navigator.platform || "PC"})`,
      });
      setSyncCfg(cfg);
      setGoogleClientSecret("");
      setSyncMsg(`Autenticado como ${cfg.email}`);
      await onImported();
      await loadSyncState();
      if (!cfg.key_bundle_conflict) {
        onOpenSyncPreview();
      }
    } catch (err) {
      setSyncError(String(err));
    } finally {
      setOauthPending(false);
    }
  };

  const handleLocalSyncAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncError(null);
    setSyncMsg(null);
    if (!serverUrl.trim() || !localUsername.trim() || !localPassword) {
      setSyncError("Preenche o servidor, utilizador e password.");
      return;
    }
    if (localIsRegister && localPassword.length < 8) {
      setSyncError("A password da conta deve ter pelo menos 8 caracteres.");
      return;
    }
    localStorage.setItem("mystreaks_server_url", serverUrl.trim());
    setOauthPending(true);
    try {
      const cfg = await invoke<SyncConfigDto>("login_or_register_local_sync", {
        serverUrl,
        username: localUsername.trim(),
        password: localPassword,
        isRegister: localIsRegister,
        deviceName: `MyStreaks Desktop (${navigator.platform || "PC"})`,
      });
      setSyncCfg(cfg);
      setLocalPassword("");
      setSyncMsg(`Autenticado como ${cfg.email}`);
      await onImported();
      await loadSyncState();
      if (!cfg.key_bundle_conflict) {
        onOpenSyncPreview();
      }
    } catch (err) {
      setSyncError(String(err));
    } finally {
      setOauthPending(false);
    }
  };

  const handleLogoutSync = async () => {
    setSyncError(null);
    await invoke("logout_sync");
    setSyncMsg("Sessão desligada.");
    await loadSyncState();
    await onSessionChanged();
  };

  const handleDeleteServerAccount = async () => {
    if (!confirmDeleteAccountChecked) return;
    setDeletingAccount(true);
    setSyncError(null);
    try {
      await invoke("delete_server_account");
      setShowDeleteAccountModal(false);
      setConfirmDeleteAccountChecked(false);
      setSyncMsg("Conta no servidor eliminada permanentemente.");
      await loadSyncState();
      await onSessionChanged();
    } catch (err) {
      setSyncError(String(err));
      setShowDeleteAccountModal(false);
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleReturnToLogin = async () => {
    await invoke("reset_welcome_state");
    await onSessionChanged();
  };

  const handleSyncNow = async () => {
    setSyncError(null);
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
      setSyncError(String(err));
    } finally {
      setSyncing(false);
    }
  };

  const openCheckpoints = async () => {
    setSyncError(null);
    try {
      const list = await invoke<LocalCheckpointDto[]>("list_local_checkpoints");
      setCheckpoints(list);
    } catch (err) {
      setSyncError(String(err));
    }
  };

  const handleCreateCheckpoint = async () => {
    setSyncError(null);
    try {
      await invoke("create_local_checkpoint", {
        reason: "Checkpoint manual nas Definições",
      });
      await openCheckpoints();
    } catch (err) {
      setSyncError(String(err));
    }
  };

  const handleRestoreCheckpoint = async (id: string) => {
    setSyncError(null);
    setRestoringCheckpointId(id);
    try {
      const sum = await invoke<ImportSummary>("restore_local_checkpoint", { id });
      setSyncMsg(
        `Checkpoint restaurado: ${sum.streaks} streaks, ${sum.tasks} tarefas, ${sum.lists} listas.`
      );
      await onImported();
      await openCheckpoints();
    } catch (err) {
      setSyncError(String(err));
    } finally {
      setRestoringCheckpointId(null);
    }
  };

  const handleRunServerBackup = async () => {
    setSyncError(null);
    try {
      await invoke("trigger_server_backup");
      await loadSyncState();
      setSyncMsg("Backup rotativo (3 ficheiros SHA-256) executado no servidor.");
    } catch (err) {
      setSyncError(String(err));
    }
  };

  const handleRestoreSlot = async (slotNum: number) => {
    setSyncError(null);
    setRestoringSlot(slotNum);
    try {
      const count = await invoke<number>("restore_server_backup_slot", {
        slot: slotNum,
      });
      setSyncMsg(`Backup #${slotNum} restaurado (${count} registos).`);
      await onImported();
    } catch (err) {
      setSyncError(String(err));
    } finally {
      setRestoringSlot(null);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    setError(null);
    try {
      await invoke("revoke_device", { deviceId });
      await openDevices();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRestoreTrashItem = async (item: TrashItemDto) => {
    await invoke("restore_deleted", {
      entityType: item.entity_type,
      syncId: item.sync_id,
    });
    await openTrash();
    await onImported();
  };

  const openNewTagModal = () => {
    setEditingTag(null);
    setTagName("");
    setTagColor("#6366f1");
    setTagType("T");
    setShowTagModal(true);
  };

  const openEditTagModal = (tg: TagDto) => {
    setEditingTag(tg);
    setTagName(tg.name);
    setTagColor(tg.color || "#6366f1");
    setTagType((tg.type as "S" | "T" | "L") || "T");
    setShowTagModal(true);
  };

  const handleSaveTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagName.trim()) return;
    await invoke("upsert_tag", {
      input: {
        sync_id: editingTag?.sync_id ?? null,
        name: tagName.trim(),
        color: tagColor,
        type: tagType,
      },
    });
    setShowTagModal(false);
    await onImported();
  };

  const handleDeleteTag = async (syncId: string) => {
    await invoke("delete_tag", { syncId });
    await onImported();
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

  const handleToggleAutoUnlock = async () => {
    const next = !autoUnlock;
    await invoke("set_auto_unlock_enabled", { enabled: next });
    setAutoUnlock(next);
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

  useEffect(() => {
    const trimmed = serverUrl.trim();
    if (!trimmed || syncCfg?.is_authenticated) {
      setLocalRegistrationEnabled(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<PublicAuthConfig>("get_public_auth_config", { serverUrl: trimmed })
        .then((cfg) => {
          if (cancelled) return;
          setLocalRegistrationEnabled(cfg.localRegistrationEnabled);
          if (!cfg.localRegistrationEnabled) {
            setLocalIsRegister(false);
          }
        })
        .catch(() => {
          if (!cancelled) setLocalRegistrationEnabled(null);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [serverUrl, syncCfg?.is_authenticated]);

  const cleanServerUrl = serverUrl.trim().toLowerCase();
  const isPlainHttp =
    cleanServerUrl.startsWith("http://") &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(cleanServerUrl);

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-2xl font-bold text-white">{t.settings}</h2>
        <p className="text-sm text-slate-400">
          Sincronização, aparência, medalhas, backup e segurança do cofre
        </p>
      </div>

      {/* Appearance, Language, Medals, Logs & Trash */}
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

        <button
          onClick={openTrash}
          className="sm:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-red-500/40 p-4 flex items-center gap-3 text-left transition"
        >
          <Trash2 className="w-5 h-5 text-slate-400" />
          <div>
            <div className="text-sm font-semibold text-white">{t.trash}</div>
            <div className="text-xs text-slate-400">
              Recuperar streaks, tarefas e notas eliminadas
            </div>
          </div>
        </button>
      </div>

      {/* JSON Backup */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="font-semibold text-white">Backup Android (.json)</h3>
        <p className="text-xs text-slate-400">
          Importa ou exporta <code>MyStreaks_Backup.json</code> compatível com a app Android.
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

      {/* Tags CRUD */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-white">Tags ({tags.length})</h3>
          <button
            onClick={openNewTagModal}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white"
          >
            <Plus className="w-3.5 h-3.5" />
            Nova Tag
          </button>
        </div>
        {tags.length === 0 ? (
          <p className="text-xs text-slate-500">Sem tags registadas.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((tg) => (
              <div
                key={tg.sync_id}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg text-white font-medium"
                style={{ backgroundColor: tg.color || "#64748b" }}
              >
                <span>
                  {tg.name} ({tg.type})
                </span>
                <button
                  onClick={() => openEditTagModal(tg)}
                  title={t.edit}
                  className="opacity-80 hover:opacity-100"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  onClick={() => handleDeleteTag(tg.sync_id)}
                  title={t.delete}
                  className="opacity-80 hover:opacity-100"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* E2EE Sync */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-white font-semibold">
            <Cloud className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3>Sincronização E2EE (CasaOS / Tailscale)</h3>
          </div>
          {syncCfg?.is_authenticated && (
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 max-w-full truncate">
              {syncCfg.email} • rev {syncCfg.last_revision}
            </span>
          )}
        </div>

        {syncCfg?.key_bundle_conflict && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/40 p-3 text-xs text-amber-200 flex items-center justify-between gap-3">
            <span>{t.keyConflictTitle}</span>
            <button
              onClick={onOpenAdoptKey}
              className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium"
            >
              {t.adoptServerKey}
            </button>
          </div>
        )}

        {syncError && (
          <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-3 text-xs text-red-200 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span className="flex-1 break-words">{syncError}</span>
            </div>
            {serverUrl.trim().toLowerCase().startsWith("https://") && (
              <button
                type="button"
                onClick={() => {
                  const raw = serverUrl.trim().replace(/^https:\/\//i, "");
                  const httpUrl = raw.includes(":") ? `http://${raw}` : `http://${raw}:8443`;
                  setServerUrl(httpUrl);
                  localStorage.setItem("mystreaks_server_url", httpUrl);
                  setSyncError(null);
                }}
                className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-[11px] font-medium text-white"
              >
                Mudar para HTTP (Tailscale)
              </button>
            )}
          </div>
        )}

        <div className="space-y-3">
          <input
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="URL Tailscale (ex: http://100.x.y.z:8443)"
            className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
            required
          />
          {isPlainHttp && (
            <div className="text-[11px] text-amber-400 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Ligação HTTP — recomendada apenas dentro da tua rede VPN Tailscale.
            </div>
          )}

          {!syncCfg?.is_authenticated && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-2 rounded-xl bg-slate-950 p-1 border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSyncAuthMode("google");
                    setSyncError(null);
                  }}
                  className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 ${
                    syncAuthMode === "google"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  <Cloud className="w-3.5 h-3.5" /> Entrar com Google
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSyncAuthMode("local");
                    setSyncError(null);
                  }}
                  className={`py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 ${
                    syncAuthMode === "local"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" /> Conta no Servidor
                </button>
              </div>

              {syncAuthMode === "google" ? (
                <form onSubmit={handleGoogleOAuth} className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="submit"
                      disabled={oauthPending}
                      className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
                    >
                      {oauthPending
                        ? "A aguardar login no browser..."
                        : "Entrar com Google (Browser)"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAdvancedOAuth((v) => !v)}
                      className="text-[11px] text-slate-400 hover:text-slate-200 underline"
                    >
                      {showAdvancedOAuth ? "Ocultar avançado" : "Avançado (opcional)"}
                    </button>
                  </div>
                  {showAdvancedOAuth && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <input
                        value={googleClientId}
                        onChange={(e) => setGoogleClientId(e.target.value)}
                        placeholder="Google Client ID (opcional — obtido do servidor)"
                        className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="password"
                        value={googleClientSecret}
                        onChange={(e) => setGoogleClientSecret(e.target.value)}
                        placeholder="Client Secret (opcional — gerido pelo servidor)"
                        className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                      />
                    </div>
                  )}
                </form>
              ) : (
                <form onSubmit={handleLocalSyncAuth} className="space-y-2.5">
                  <div className="flex gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setLocalIsRegister(false)}
                      className={`px-3 py-1 rounded-lg border ${
                        !localIsRegister
                          ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                          : "border-slate-800 text-slate-400"
                      }`}
                    >
                      Já tenho conta
                    </button>
                    {localRegistrationEnabled !== false && (
                      <button
                        type="button"
                        onClick={() => setLocalIsRegister(true)}
                        className={`px-3 py-1 rounded-lg border ${
                          localIsRegister
                            ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                            : "border-slate-800 text-slate-400"
                        }`}
                      >
                        Criar conta no servidor
                      </button>
                    )}
                  </div>
                  {localRegistrationEnabled === false && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-2 text-[11px] text-amber-300">
                      {t.localRegDisabledNotice}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      value={localUsername}
                      onChange={(e) => setLocalUsername(e.target.value)}
                      placeholder="Nome de utilizador"
                      className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                      required
                    />
                    <input
                      type="password"
                      value={localPassword}
                      onChange={(e) => setLocalPassword(e.target.value)}
                      placeholder="Password da conta"
                      className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={oauthPending}
                    className="rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
                  >
                    {oauthPending
                      ? "A autenticar..."
                      : localIsRegister
                        ? "Criar Conta e Ligar"
                        : "Entrar com Conta Local"}
                  </button>
                </form>
              )}

              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={handleReturnToLogin}
                  className="text-[11px] text-slate-400 hover:text-white underline"
                >
                  Abrir ecrã inicial de Login / Registo
                </button>
              </div>
            </div>
          )}
        </div>

        {syncCfg?.is_authenticated && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                onClick={onOpenSyncPreview}
                className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2.5 text-xs font-medium text-white transition"
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.syncPreview}</span>
              </button>
              <button
                onClick={handleSyncNow}
                disabled={syncing}
                className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 px-3.5 py-2.5 text-xs font-medium text-white transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncing ? "animate-spin" : ""}`} />
                <span className="truncate">{syncing ? "A sincronizar..." : t.syncNow}</span>
              </button>
              <button
                onClick={openCheckpoints}
                className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-3.5 py-2.5 text-xs font-medium text-white transition"
              >
                <History className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Pontos de Restauro</span>
              </button>
              <button
                onClick={handleRunServerBackup}
                className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-3.5 py-2.5 text-xs font-medium text-white transition"
              >
                <HardDrive className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Forçar Backup Servidor</span>
              </button>
              <button
                onClick={openDevices}
                className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-3.5 py-2.5 text-xs font-medium text-white transition"
              >
                <MonitorSmartphone className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.devicesTitle}</span>
              </button>
              <button
                onClick={handleLogoutSync}
                className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-red-900/50 px-3.5 py-2.5 text-xs font-medium text-slate-300 hover:text-red-200 transition"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Terminar Sessão (Logout)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteAccountChecked(false);
                  setShowDeleteAccountModal(true);
                }}
                className="sm:col-span-2 flex items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-950/30 hover:bg-red-900/40 px-3.5 py-2.5 text-xs font-medium text-red-300 transition"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.deleteAccount}</span>
              </button>
            </div>

            {backupSlots.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                {backupSlots.map((slot) => (
                  <div
                    key={slot.slot}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 text-[11px] flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="font-semibold text-white">Backup #{slot.slot}</div>
                      <div className={slot.sha256Valid ? "text-emerald-400" : "text-slate-500"}>
                        {slot.exists
                          ? slot.sha256Valid
                            ? `SHA-256 OK (${Math.round(slot.sizeBytes / 1024)} KB)`
                            : "SHA-256 Inválido"
                          : "Vazio"}
                      </div>
                    </div>
                    {slot.exists && slot.sha256Valid && (
                      <button
                        onClick={() => handleRestoreSlot(slot.slot)}
                        disabled={restoringSlot === slot.slot}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-white text-[11px] font-medium transition"
                      >
                        {restoringSlot === slot.slot ? "..." : t.restoreSlot}
                      </button>
                    )}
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

      {/* Master Password */}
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

      {/* Autostart */}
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

      {/* Vault Security: Auto-unlock, Auto-lock & Lock Now */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-center gap-2 text-white font-semibold">
          <Shield className="w-4 h-4 text-indigo-400" />
          <h3>Segurança do Cofre</h3>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-medium text-white">{t.autoUnlockLabel}</div>
            <p className="text-xs text-slate-400">
              Guarda a chave no Keyring do Sistema Operativo entre sessões.
            </p>
          </div>
          <button
            onClick={handleToggleAutoUnlock}
            className={`px-4 py-2 rounded-xl text-xs font-medium transition ${
              autoUnlock
                ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                : "bg-slate-800 hover:bg-slate-700 text-slate-300"
            }`}
          >
            {autoUnlock ? "Ativado" : "Desativado"}
          </button>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-white">{t.autoLockLabel}</span>
          <select
            value={autoLockMinutes}
            onChange={(e) => onChangeAutoLockMinutes(Number(e.target.value))}
            className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-1.5 text-xs text-white"
          >
            <option value={0}>{t.never}</option>
            <option value={5}>5 {t.minutes}</option>
            <option value={15}>15 {t.minutes}</option>
            <option value={30}>30 {t.minutes}</option>
            <option value={60}>60 {t.minutes}</option>
          </select>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-800">
          <p className="text-xs text-slate-400">
            Bloqueia o cofre imediatamente e limpa a chave em memória.
          </p>
          <button
            onClick={onLock}
            className="flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-medium text-white transition"
          >
            <Lock className="w-4 h-4" />
            Bloquear Agora
          </button>
        </div>
      </div>

      {/* Tag Create/Edit Modal */}
      {showTagModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSaveTag}
            className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">
                {editingTag ? "Editar Tag" : "Nova Tag"}
              </h3>
              <button
                type="button"
                onClick={() => setShowTagModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              value={tagName}
              onChange={(e) => setTagName(e.target.value)}
              placeholder="Nome da Tag"
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white"
              required
              autoFocus
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Área</label>
                <select
                  value={tagType}
                  onChange={(e) => setTagType(e.target.value as "S" | "T" | "L")}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                >
                  <option value="S">Streaks (S)</option>
                  <option value="T">Tarefas (T)</option>
                  <option value="L">Listas (L)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Cor</label>
                <input
                  type="color"
                  value={tagColor}
                  onChange={(e) => setTagColor(e.target.value)}
                  className="w-full h-9 rounded-xl bg-slate-950 border border-slate-800 p-1 cursor-pointer"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTagModal(false)}
                className="px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white"
              >
                {t.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Devices Modal */}
      {devices && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-lg w-full max-h-[80vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white font-semibold">
                <MonitorSmartphone className="w-5 h-5 text-indigo-400" />
                <h3>{t.devicesTitle}</h3>
              </div>
              <button onClick={() => setDevices(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-2.5">
              {devices.length === 0 ? (
                <p className="text-xs text-slate-500">Nenhum dispositivo ativo.</p>
              ) : (
                devices.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-white flex items-center gap-2">
                        <span>{d.deviceName}</span>
                        {d.isCurrent && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-medium">
                            Dispositivo atual
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Sessão criada:{" "}
                        {new Date(d.createdAt).toLocaleDateString(locale)}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRevokeDevice(d.id)}
                      className="px-3 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white transition"
                    >
                      {t.revokeDevice}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Trash Modal */}
      {trashItems && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-lg w-full max-h-[80vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white font-semibold">
                <Trash2 className="w-5 h-5 text-red-400" />
                <h3>{t.trash}</h3>
              </div>
              <div className="flex items-center gap-2">
                {trashItems.length > 0 && (
                  <button
                    onClick={async () => {
                      await invoke("empty_trash");
                      setTrashItems([]);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white text-xs transition"
                  >
                    Esvaziar Lixeira
                  </button>
                )}
                <button
                  onClick={() => setTrashItems(null)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-5 overflow-y-auto space-y-2.5">
              {trashItems.length === 0 ? (
                <p className="text-xs text-slate-500">{t.emptyTrash}</p>
              ) : (
                trashItems.map((item) => (
                  <div
                    key={`${item.entity_type}-${item.sync_id}`}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-indigo-300 mr-2 uppercase">
                        {item.entity_type}
                      </span>
                      <span className="text-white font-medium">{item.label}</span>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {new Date(item.deleted_at).toLocaleString(locale)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleRestoreTrashItem(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {t.restore}
                      </button>
                      <button
                        onClick={async () => {
                          await invoke("permanently_delete_item", {
                            entityType: item.entity_type,
                            syncId: item.sync_id,
                          });
                          setTrashItems((prev) =>
                            prev ? prev.filter((x) => !(x.entity_type === item.entity_type && x.sync_id === item.sync_id)) : prev
                          );
                        }}
                        title="Eliminar permanentemente"
                        className="p-1.5 rounded-lg bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Medals Modal */}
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

      {/* Logs Modal */}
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
                      {new Date(l.created_at).toLocaleString(locale)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {/* Local Checkpoints Modal */}
      {checkpoints && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-lg w-full max-h-[85vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-white font-semibold">
                <History className="w-5 h-5 text-indigo-400" />
                <h3>Pontos de Restauro Locais Encriptados</h3>
              </div>
              <button onClick={() => setCheckpoints(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-slate-400">
                  Snapshots criados automaticamente antes de receber alterações do servidor.
                </p>
                <button
                  onClick={handleCreateCheckpoint}
                  className="shrink-0 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white"
                >
                  + Criar Agora
                </button>
              </div>
              {checkpoints.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  Ainda não existem pontos de restauro guardados neste dispositivo.
                </p>
              ) : (
                checkpoints.map((cp) => (
                  <div
                    key={cp.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-medium text-white">{cp.reason}</div>
                      <div className="text-[11px] text-slate-400">
                        {new Date(cp.created_at).toLocaleString(locale)} •{" "}
                        {Math.max(1, Math.round(cp.size_bytes / 1024))} KB
                      </div>
                    </div>
                    <button
                      onClick={() => handleRestoreCheckpoint(cp.id)}
                      disabled={restoringCheckpointId === cp.id}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-medium"
                    >
                      {restoringCheckpointId === cp.id ? "..." : t.restore}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {showDeleteAccountModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <div className="max-w-md w-full rounded-2xl border border-red-500/40 bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-400 font-semibold">
                <AlertTriangle className="w-5 h-5" />
                <h3>{t.deleteAccount}</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowDeleteAccountModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {t.deleteAccountConfirm}
            </p>
            <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmDeleteAccountChecked}
                onChange={(e) => setConfirmDeleteAccountChecked(e.target.checked)}
                className="mt-0.5 rounded border-slate-700 bg-slate-950"
              />
              <span>Confirmo que pretendo eliminar permanentemente a minha conta no servidor.</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDeleteAccountModal(false)}
                className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={!confirmDeleteAccountChecked || deletingAccount}
                onClick={handleDeleteServerAccount}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 text-xs font-semibold text-white"
              >
                {deletingAccount ? "..." : t.deleteAccount}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
