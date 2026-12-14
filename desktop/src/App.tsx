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
  KeyRound,
  AlertTriangle,
  RefreshCw,
  WifiOff,
  CheckCircle2,
  ShieldAlert,
  LogOut,
  LogIn,
} from "lucide-react";
import StreaksView from "./components/StreaksView";
import TasksView from "./components/TasksView";
import WeekView from "./components/WeekView";
import DiaryView from "./components/DiaryView";
const ListsView = lazy(() => import("./components/ListsView"));
import SettingsView from "./components/SettingsView";
import ConflictsModal from "./components/ConflictsModal";
import WelcomeAuthScreen from "./components/WelcomeAuthScreen";
import SyncPreviewModal from "./components/SyncPreviewModal";
import { TRANSLATIONS, type LangCode } from "./i18n";
import type {
  SyncConfigDto,
  SyncConflictDto,
  SyncPreviewDto,
  SyncResultDto,
  SyncStatusEvent,
  TagDto,
  VaultStatus,
} from "./types";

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
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Locked mode: password vs recovery key
  const [forgotMode, setForgotMode] = useState(false);
  const [recoverRk, setRecoverRk] = useState("");
  const [recoverNewPw, setRecoverNewPw] = useState("");
  const [tags, setTags] = useState<TagDto[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflictDto[]>([]);
  const [showConflicts, setShowConflicts] = useState(false);
  const [syncConfig, setSyncConfig] = useState<SyncConfigDto | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusEvent | null>(null);
  const [showSyncPreview, setShowSyncPreview] = useState(false);
  const [startupPreviewChecked, setStartupPreviewChecked] = useState(false);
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

  useEffect(() => {
    document.documentElement.lang = lang;
    invoke("set_app_language", { lang }).catch(() => {});
  }, [lang]);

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

  const refreshStatus = async (openPreviewIfAuthenticated = false) => {
    try {
      const res = await invoke<VaultStatus>("get_vault_status");
      setStatus(res);
      if (res.is_unlocked) {
        await loadTagsAndConflicts();
        if (openPreviewIfAuthenticated && res.is_authenticated) {
          setShowSyncPreview(true);
        } else if (!startupPreviewChecked && !res.needs_welcome && res.is_authenticated) {
          setStartupPreviewChecked(true);
          invoke<SyncPreviewDto>("get_sync_preview")
            .then(async (preview) => {
              const hasRisk =
                preview.remote_older_count > 0 || preview.pull_delete_count >= 3;
              if (hasRisk) {
                setShowSyncPreview(true);
                return;
              }
              const totalChanges =
                preview.push_count +
                preview.pull_new_count +
                preview.pull_update_count +
                preview.pull_delete_count +
                preview.conflict_count;
              if (totalChanges > 0) {
                const syncRes = await invoke<SyncResultDto>("sync_now");
                await loadTagsAndConflicts();
                if (syncRes.pulled > 0 || syncRes.conflicts_created > 0) {
                  setSyncVersion((v) => v + 1);
                }
              }
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    refreshStatus();
    const unlistenSync = listen<SyncResultDto>("sync-completed", (ev) => {
      loadTagsAndConflicts();
      if (ev.payload && (ev.payload.pulled > 0 || ev.payload.conflicts_created > 0)) {
        setSyncVersion((v) => v + 1);
      }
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

  const handleLock = async () => {
    await invoke("lock_vault");
    await refreshStatus(false);
  };

  const handleLogout = async () => {
    await invoke("logout_sync").catch(() => {});
    setSyncConfig(null);
    setShowSyncPreview(false);
    setStartupPreviewChecked(false);
    await refreshStatus(false);
  };

  const handleGoToLogin = async () => {
    await invoke("reset_welcome_state").catch(() => {});
    await refreshStatus(false);
  };

  if (!status) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-200">
        <p className="text-sm text-slate-400">A iniciar cofre encriptado...</p>
      </div>
    );
  }

  if (status.needs_welcome || !status.is_initialized) {
    return (
      <WelcomeAuthScreen
        status={status}
        lang={lang}
        onFinishedOffline={async () => {
          await refreshStatus(false);
        }}
        onAuthenticatedComplete={async (hasKeyConflict) => {
          await refreshStatus(false);
          if (hasKeyConflict) {
            setShowAdoptKeyModal(true);
          } else {
            setShowSyncPreview(true);
          }
        }}
      />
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
          <button
            type="button"
            onClick={handleLogout}
            className="w-full text-center text-[11px] text-slate-400 hover:text-slate-200 underline"
          >
            Terminar Sessão / Voltar ao Login
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      <aside className="w-56 shrink-0 h-screen sticky top-0 overflow-y-auto border-r border-slate-800/80 bg-slate-900/60 p-4 flex flex-col justify-between gap-4">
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
            <button
              type="button"
              onClick={() => setShowSyncPreview(true)}
              title={syncStatus?.message || t.syncPreview}
              className={`w-full px-3 py-1.5 rounded-xl text-[11px] flex items-center gap-2 border transition ${
                syncStatus?.state === "warning"
                  ? "text-amber-200 bg-amber-500/15 border-amber-500/40 hover:bg-amber-500/25"
                  : syncStatus?.state === "error"
                    ? "text-red-300 bg-red-500/10 border-red-500/30 hover:bg-red-500/20"
                    : "text-slate-400 bg-slate-950/50 border-slate-800/60 hover:text-slate-200 hover:border-slate-700"
              }`}
            >
              {syncStatus?.state === "offline" ? (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{t.offline}</span>
                </>
              ) : syncStatus?.state === "warning" ? (
                <>
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate font-medium">{t.syncWarning}</span>
                </>
              ) : syncStatus?.state === "error" ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="truncate text-red-300">{t.syncError}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{t.synced}</span>
                </>
              )}
            </button>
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
          {syncConfig?.is_authenticated ? (
            <>
              {syncConfig.email && (
                <div
                  title={syncConfig.email}
                  className="px-3 py-1 text-[11px] text-slate-400 truncate"
                >
                  {syncConfig.email}
                </div>
              )}
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-slate-300 hover:text-red-200 hover:bg-red-950/40 transition"
              >
                <LogOut className="w-4 h-4" />
                {t.logoutAccount}
              </button>
            </>
          ) : (
            <button
              onClick={handleGoToLogin}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-indigo-300 hover:text-white hover:bg-indigo-600/30 border border-indigo-500/30 transition"
            >
              <LogIn className="w-4 h-4" />
              {t.loginAccount}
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
        {conflicts.length > 0 && (
          <div className="mb-5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                <strong>{conflicts.length}</strong> conflito(s) detetado(s). Os restantes dados continuam a sincronizar automaticamente em tempo real.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowConflicts(true)}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium transition"
            >
              Resolver {t.conflicts}
            </button>
          </div>
        )}
        {activeTab === "streaks" && <StreaksView syncVersion={syncVersion} tags={tags} lang={lang} />}
        {activeTab === "tasks" && <TasksView syncVersion={syncVersion} tags={tags} lang={lang} />}
        {activeTab === "week" && <WeekView syncVersion={syncVersion} tags={tags} lang={lang} />}
        {activeTab === "diary" && <DiaryView syncVersion={syncVersion} tags={tags} lang={lang} />}
        {activeTab === "lists" && (
          <Suspense
            fallback={
              <div className="text-sm text-slate-400">...</div>
            }
          >
            <ListsView syncVersion={syncVersion} tags={tags} lang={lang} />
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
            onOpenSyncPreview={() => setShowSyncPreview(true)}
            onSessionChanged={async () => {
              await refreshStatus(false);
              setSyncVersion((v) => v + 1);
            }}
          />
        )}
      </main>

      {showConflicts && (
        <ConflictsModal
          conflicts={conflicts}
          lang={lang}
          onClose={() => setShowConflicts(false)}
          onResolved={async () => {
            await loadTagsAndConflicts();
            setSyncVersion((v) => v + 1);
          }}
        />
      )}

      {showSyncPreview && (
        <SyncPreviewModal
          lang={lang}
          onClose={() => setShowSyncPreview(false)}
          onSynced={async () => {
            await loadTagsAndConflicts();
            setSyncVersion((v) => v + 1);
          }}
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
