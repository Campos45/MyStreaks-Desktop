import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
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
} from "lucide-react";
import StreaksView from "./components/StreaksView";
import TasksView from "./components/TasksView";
import WeekView from "./components/WeekView";
import DiaryView from "./components/DiaryView";
import ListsView from "./components/ListsView";
import SettingsView from "./components/SettingsView";
import type { TagDto } from "./types";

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
  const [tags, setTags] = useState<TagDto[]>([]);

  const loadTags = async () => {
    try {
      const data = await invoke<TagDto[]>("get_tags");
      setTags(data);
    } catch {
      // Vault locked
    }
  };

  const refreshStatus = async () => {
    try {
      const res = await invoke<VaultStatus>("get_vault_status");
      setStatus(res);
      if (res.is_unlocked) {
        await loadTags();
      }
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    refreshStatus();
  }, []);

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
        <form
          onSubmit={handleSetup}
          className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-4"
        >
          <div className="flex items-center gap-3 text-indigo-400">
            <ShieldCheck className="w-7 h-7" />
            <div>
              <h1 className="text-lg font-semibold text-white">Criar Cofre MyStreaks</h1>
              <p className="text-xs text-slate-400">
                Encriptação local SQLCipher + Argon2id
              </p>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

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
      </div>
    );
  }

  if (!status.is_unlocked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
        <form
          onSubmit={handleUnlock}
          className="max-w-sm w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-4"
        >
          <div className="flex items-center gap-3 text-indigo-400">
            <Lock className="w-6 h-6" />
            <div>
              <h1 className="text-lg font-semibold text-white">Cofre Bloqueado</h1>
              <p className="text-xs text-slate-400">Introduz a tua Master Password</p>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
              {error}
            </div>
          )}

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
            {TABS.map(({ key, label, icon: Icon }) => {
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
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        <button
          onClick={handleLock}
          className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white hover:bg-slate-800/70 transition"
        >
          <Lock className="w-4 h-4" />
          Bloquear Cofre
        </button>
      </aside>

      <main className="flex-1 p-8 overflow-y-auto">
        {activeTab === "streaks" && <StreaksView tags={tags} />}
        {activeTab === "tasks" && <TasksView tags={tags} />}
        {activeTab === "week" && <WeekView />}
        {activeTab === "diary" && <DiaryView />}
        {activeTab === "lists" && <ListsView tags={tags} />}
        {activeTab === "settings" && (
          <SettingsView tags={tags} onImported={loadTags} onLock={handleLock} />
        )}
      </main>
    </div>
  );
}
