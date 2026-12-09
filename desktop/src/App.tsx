import { lazy, Suspense, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Flame,
  CheckSquare,
  CalendarDays,
  BookOpen,
  StickyNote,
  Settings,
  Lock,
  ShieldCheck,
  KeyRound,
  AlertTriangle,
  RefreshCw,
  WifiOff,
  CheckCircle2,
} from "lucide-react";
import StreaksView from "./components/StreaksView";
import TasksView from "./components/TasksView";
import WeekView from "./components/WeekView";
import DiaryView from "./components/DiaryView";
const ListsView = lazy(() => import("./components/ListsView"));
import SettingsView from "./components/SettingsView";
import ConflictsModal from "./components/ConflictsModal";
import { TRANSLATIONS, type LangCode } from "./i18n";
import type {
  SyncConfigDto,
  SyncConflictDto,
  SyncStatusEvent,
  TagDto,
} from "./types";

type VaultStatus = {
  is_initialized: boolean;
  is_unlocked: boolean;
};

type SetupResponse = {
  recovery_key: string;
};

type TabKey = "streaks" | "tasks" | "week" | "diary" | "lists" | "settings";

const TABS: { key: TabKey; label: string; icon: typeof Flame }[] = [
  { key: "streaks", label: "Streaks", icon: Flame },
  { key: "tasks", label: "Tarefas", icon: CheckSquare },
  { key: "week", label: "Semana", icon: CalendarDays },
  { key: "diary", label: "Diário", icon: BookOpen },
  { key: "lists", label: "Listas", icon: StickyNote },
  { key: "settings", label: "Definições", icon: Settings },
];

export default function App() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("streaks");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Setup mode: create vs restore from server
  const [setupMode, setSetupMode] = useState<"create" | "restore">("create");
  const [restoreServerUrl, setRestoreServerUrl] = useState("");
  const [restoreClientId, setRestoreClientId] = useState("");
  const [restoreClientSecret, setRestoreClientSecret] = useState("");
  const [showRestoreAdvanced, setShowRestoreAdvanced] = useState(false);
  const [restoreUseRk, setRestoreUseRk] = useState(false);
  const [restoreSecret, setRestoreSecret] = useState("");
  const [restoreNewPw, setRestoreNewPw] = useState("");

  // Locked mode: password vs recovery key
  const [forgotMode, setForgotMode] = useState(false);
  const [recoverRk, setRecoverRk] = useState("");
  const [recoverNewPw, setRecoverNewPw] = useState("");
  const [tags, setTags] = useState<TagDto[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflictDto[]>([]);
  const [showConflicts, setShowConflicts] = useState(false);
  const [syncConfig, setSyncConfig] = useState<SyncConfigDto | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusEvent | null>(null);
  const [showAdoptKeyModal, setShowAdoptKeyModal] = useState(false);
  const [adoptSecret, setAdoptSecret] = useState("");
  const [adoptUseRk, setAdoptUseRk] = useState(false);
  const [adoptNewPw, setAdoptNewPw] = useState("");
  const [adoptError, setAdoptError] = useState<string | null>(null);
  const [adoptingKey, setAdoptingKey] = useState(false);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(
    () => Number(localStorage.getItem("mystreaks_autolock_min") || "0")
  );
  const [syncVersion, setSyncVersion] = useState(0);
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem("mystreaks_theme") !== "light"
  );
  const [lang, setLang] = useState<LangCode>(
    () => (localStorage.getItem("mystreaks_lang") as LangCode) || "pt"
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("mystreaks_theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  const handleChangeLang = (next: LangCode) => {
    setLang(next);
    localStorage.setItem("mystreaks_lang", next);
  };

  const handleChangeAutoLockMinutes = (mins: number) => {
    setAutoLockMinutes(mins);
    localStorage.setItem("mystreaks_autolock_min", String(mins));
  };

  const t = TRANSLATIONS[lang];

  const loadTagsAndConflicts = async () => {
    try {
      const [tagData, conflictData, cfg] = await Promise.all([
        invoke<TagDto[]>("get_tags"),
        invoke<SyncConflictDto[]>("get_sync_conflicts"),
        invoke<SyncConfigDto>("get_sync_config"),
      ]);
      setTags(tagData);
      setConflicts(conflictData);
      setSyncConfig(cfg);
      if (cfg.key_bundle_conflict) {
        setShowAdoptKeyModal(true);
      }
    } catch {
      // Vault locked
    }
  };

  const refreshStatus = async () => {
    try {
      const res = await invoke<VaultStatus>("get_vault_status");
      setStatus(res);
      if (res.is_unlocked) {
        await loadTagsAndConflicts();
      }
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    refreshStatus();
    const unlistenSync = listen("sync-completed", () => {
      loadTagsAndConflicts();
      setSyncVersion((v) => v + 1);
    });
    const unlistenStatus = listen<SyncStatusEvent>("sync-status", (ev) => {
      setSyncStatus(ev.payload);
    });
    return () => {
      unlistenSync.then((u) => u());
      unlistenStatus.then((u) => u());
    };
  }, []);

  useEffect(() => {
    if (!status?.is_unlocked || autoLockMinutes <= 0) return;
    let timer: ReturnType<typeof setTimeout>;
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        invoke("lock_vault").then(() => refreshStatus());
      }, autoLockMinutes * 60_000);
    };
    const events = ["mousemove", "keydown", "mousedown", "scroll"] as const;
    events.forEach((ev) => window.addEventListener(ev, resetTimer));
    resetTimer();
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [status?.is_unlocked, autoLockMinutes]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("A Master Password deve ter pelo menos 8 caracteres.");
      return;
    }
    if (password !== confirmPassword) {
      setError("As passwords não coincidem.");
      return;
    }
    setLoading(true);
    try {
      const res = await invoke<SetupResponse>("setup_vault", { password });
      setRecoveryKey(res.recovery_key);
      setPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await invoke("unlock_vault", { password });
      setPassword("");
      await refreshStatus();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRecoverLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await invoke("recover_local_vault", {
        recoveryKey: recoverRk,
        newPassword: recoverNewPw,
      });
      setRecoverRk("");
      setRecoverNewPw("");
      setForgotMode(false);
      await refreshStatus();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRestoreFromServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await invoke("restore_from_server_bundle", {
        serverUrl: restoreServerUrl,
        googleClientId: restoreClientId.trim() || null,
        googleClientSecret: restoreClientSecret.trim() || null,
        secret: restoreSecret,
        useRecoveryKey: restoreUseRk,
        newPassword: restoreUseRk ? restoreNewPw : null,
        deviceName: navigator.platform || "Desktop",
      });
      setRestoreSecret("");
      setRestoreNewPw("");
      await refreshStatus();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleLock = async () => {
    await invoke("lock_vault");
    await refreshStatus();
  };

  if (!status) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-200">
        <p className="text-sm text-slate-400">A iniciar cofre encriptado...</p>
      </div>
    );
  }

  if (recoveryKey) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
        <div className="max-w-lg w-full rounded-2xl border border-amber-500/30 bg-slate-900 p-6 shadow-xl">
          <div className="flex items-center gap-3 text-amber-400 mb-3">
            <KeyRound className="w-6 h-6" />
            <h1 className="text-lg font-semibold">Guarda a tua Recovery Key</h1>
          </div>
          <p className="text-sm text-slate-300 mb-4">
            Como a app usa encriptação Zero-Knowledge (SQLCipher + AES-256-GCM),
            se perderes a Master Password esta chave é a <strong>única</strong> forma
            de recuperar os teus dados.
          </p>
          <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 font-mono text-sm text-emerald-400 break-all select-all mb-5">
            {recoveryKey}
          </div>
          <button
            onClick={async () => {
              setRecoveryKey(null);
              await refreshStatus();
            }}
            className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 py-2.5 text-sm font-medium text-white transition"
          >
            Já guardei num local seguro — Entrar
          </button>
        </div>
      </div>
    );
  }

  if (!status.is_initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
        <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-4">
          <div className="flex items-center gap-3 text-indigo-400">
            <ShieldCheck className="w-7 h-7" />
            <div>
              <h1 className="text-lg font-semibold text-white">MyStreaks Desktop</h1>
              <p className="text-xs text-slate-400">
                Encriptação Zero-Knowledge (SQLCipher + Argon2id)
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-950 border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setSetupMode("create");
                setError(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium transition ${
                setupMode === "create"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Criar Novo Cofre
            </button>
            <button
              type="button"
              onClick={() => {
                setSetupMode("restore");
                setError(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium transition ${
                setupMode === "restore"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Restaurar do Servidor
            </button>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {setupMode === "create" ? (
            <form onSubmit={handleSetup} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Master Password
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 8 caracteres"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Confirmar Master Password
                </label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repete a password"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition"
              >
                {loading ? "A gerar chaves..." : "Criar Cofre Encriptado"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRestoreFromServer} className="space-y-3">
              <input
                value={restoreServerUrl}
                onChange={(e) => setRestoreServerUrl(e.target.value)}
                placeholder="URL Tailscale (ex: http://100.x.y.z:8443)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                required
              />
              {showRestoreAdvanced && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={restoreClientId}
                    onChange={(e) => setRestoreClientId(e.target.value)}
                    placeholder="Google Client ID (opc.)"
                    className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="password"
                    value={restoreClientSecret}
                    onChange={(e) => setRestoreClientSecret(e.target.value)}
                    placeholder="Client Secret (opc.)"
                    className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
              )}
              <button
                type="button"
                onClick={() => setShowRestoreAdvanced((v) => !v)}
                className="text-[11px] text-slate-400 hover:text-slate-200 underline"
              >
                {showRestoreAdvanced ? "Ocultar avançado" : "Avançado (Client ID opcional)"}
              </button>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restoreUseRk}
                  onChange={(e) => setRestoreUseRk(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950"
                />
                Usar Recovery Key em vez da Master Password
              </label>
              <input
                type={restoreUseRk ? "text" : "password"}
                value={restoreSecret}
                onChange={(e) => setRestoreSecret(e.target.value)}
                placeholder={restoreUseRk ? "Recovery Key (XXXX-XXXX-...)" : "Master Password"}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                required
              />
              {restoreUseRk && (
                <input
                  type="password"
                  value={restoreNewPw}
                  onChange={(e) => setRestoreNewPw(e.target.value)}
                  placeholder="Definir nova Master Password (8+)"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  required
                />
              )}
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition"
              >
                {loading ? "A autenticar e restaurar..." : "Entrar com Google e Restaurar"}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  if (!status.is_unlocked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
        <div className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-4">
          <div className="flex items-center gap-3 text-indigo-400">
            <Lock className="w-6 h-6" />
            <div>
              <h1 className="text-lg font-semibold text-white">
                {forgotMode ? "Recuperar Cofre" : "Cofre Bloqueado"}
              </h1>
              <p className="text-xs text-slate-400">
                {forgotMode
                  ? "Introduz a Recovery Key e define uma nova password"
                  : "Introduz a tua Master Password"}
              </p>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
              {error}
            </div>
          )}

          {!forgotMode ? (
            <form onSubmit={handleUnlock} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Master Password"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                autoFocus
                required
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition"
              >
                {loading ? "A desbloquear..." : "Desbloquear"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRecoverLocal} className="space-y-3">
              <input
                type="text"
                value={recoverRk}
                onChange={(e) => setRecoverRk(e.target.value)}
                placeholder="Recovery Key (XXXX-XXXX-...)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                required
              />
              <input
                type="password"
                value={recoverNewPw}
                onChange={(e) => setRecoverNewPw(e.target.value)}
                placeholder="Nova Master Password (8+)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                required
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition"
              >
                {loading ? "A recuperar..." : "Recuperar e Desbloquear"}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={() => {
              setForgotMode(!forgotMode);
              setError(null);
            }}
            className="w-full text-center text-xs text-indigo-400 hover:text-indigo-300"
          >
            {forgotMode
              ? "Voltar para Master Password"
              : "Esqueci a Master Password (usar Recovery Key)"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      <aside className="w-56 border-r border-slate-800/80 bg-slate-900/60 p-4 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-2.5 px-2 py-2 mb-6">
            <Flame className="w-6 h-6 text-orange-500" />
            <span className="font-bold text-base tracking-tight">MyStreaks</span>
          </div>
          <nav className="space-y-1">
            {TABS.map(({ key, icon: Icon }) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  onClick={() => setActiveTab(key)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition ${
                    active
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {t[key]}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-1.5">
          {syncConfig?.is_authenticated && (
            <div className="px-3 py-1.5 rounded-xl text-[11px] flex items-center gap-2 text-slate-400 bg-slate-950/50 border border-slate-800/60">
              {syncStatus?.state === "offline" ? (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{t.offline}</span>
                </>
              ) : syncStatus?.state === "error" ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="truncate text-red-300" title={syncStatus.message}>
                    {t.syncError}
                  </span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{t.synced}</span>
                </>
              )}
            </div>
          )}
          {syncConfig?.key_bundle_conflict && (
            <button
              onClick={() => setShowAdoptKeyModal(true)}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium bg-red-500/15 text-red-300 border border-red-500/30 hover:bg-red-500/25 transition"
            >
              <KeyRound className="w-4 h-4 shrink-0" />
              <span className="truncate">{t.adoptServerKey}</span>
            </button>
          )}
          {conflicts.length > 0 && (
            <button
              onClick={() => setShowConflicts(true)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                {t.conflicts}
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/30 text-[11px]">
                {conflicts.length}
              </span>
            </button>
          )}
          <button
            onClick={handleLock}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white hover:bg-slate-800/70 transition"
          >
            <Lock className="w-4 h-4" />
            {t.lockVault}
          </button>
        </div>
      </aside>

      <main className="flex-1 p-8 overflow-y-auto">
        {activeTab === "streaks" && <StreaksView key={`s-${syncVersion}`} tags={tags} lang={lang} />}
        {activeTab === "tasks" && <TasksView key={`t-${syncVersion}`} tags={tags} lang={lang} />}
        {activeTab === "week" && <WeekView key={`w-${syncVersion}`} lang={lang} />}
        {activeTab === "diary" && <DiaryView key={`d-${syncVersion}`} lang={lang} />}
        {activeTab === "lists" && (
          <Suspense
            fallback={
              <div className="text-sm text-slate-400">A carregar editor...</div>
            }
          >
            <ListsView key={`l-${syncVersion}`} tags={tags} lang={lang} />
          </Suspense>
        )}
        {activeTab === "settings" && (
          <SettingsView
            tags={tags}
            onImported={loadTagsAndConflicts}
            onLock={handleLock}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            lang={lang}
            onChangeLang={handleChangeLang}
            autoLockMinutes={autoLockMinutes}
            onChangeAutoLockMinutes={handleChangeAutoLockMinutes}
            onOpenAdoptKey={() => setShowAdoptKeyModal(true)}
          />
        )}
      </main>

      {showConflicts && (
        <ConflictsModal
          conflicts={conflicts}
          lang={lang}
          onClose={() => setShowConflicts(false)}
          onResolved={loadTagsAndConflicts}
        />
      )}

      {showAdoptKeyModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setAdoptError(null);
              setAdoptingKey(true);
              try {
                await invoke("adopt_server_key_bundle", {
                  secret: adoptSecret,
                  useRecoveryKey: adoptUseRk,
                  newPassword: adoptUseRk && adoptNewPw.trim() ? adoptNewPw.trim() : null,
                });
                setAdoptSecret("");
                setAdoptNewPw("");
                setShowAdoptKeyModal(false);
                await loadTagsAndConflicts();
                setSyncVersion((v) => v + 1);
              } catch (err) {
                setAdoptError(String(err));
              } finally {
                setAdoptingKey(false);
              }
            }}
            className="max-w-md w-full rounded-2xl border border-amber-500/40 bg-slate-900 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <KeyRound className="w-6 h-6 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-white">
                  {t.keyConflictTitle}
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  {t.keyConflictDesc}
                </p>
              </div>
            </div>

            {adoptError && (
              <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-2.5 text-xs text-red-200">
                {adoptError}
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={adoptUseRk}
                onChange={(e) => setAdoptUseRk(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              Usar Recovery Key em vez da Master Password
            </label>

            <input
              type={adoptUseRk ? "text" : "password"}
              value={adoptSecret}
              onChange={(e) => setAdoptSecret(e.target.value)}
              placeholder={
                adoptUseRk
                  ? "Recovery Key original (XXXX-XXXX-...)"
                  : "Master Password original da conta"
              }
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              required
            />

            {adoptUseRk && (
              <input
                type="password"
                value={adoptNewPw}
                onChange={(e) => setAdoptNewPw(e.target.value)}
                placeholder="Nova Master Password local (opcional, 8+ chars)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
              />
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAdoptKeyModal(false)}
                className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={adoptingKey}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${adoptingKey ? "animate-spin" : ""}`} />
                {adoptingKey ? "..." : t.adoptServerKey}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
