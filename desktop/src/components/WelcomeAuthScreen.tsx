import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  KeyRound,
  Lock,
  ShieldCheck,
  UserPlus,
  WifiOff,
} from "lucide-react";
import type { BootstrapAuthDto, SyncConfigDto, VaultStatus } from "../types";

type SetupResponse = {
  recovery_key: string;
};

type AuthTab = "google" | "local";

export default function WelcomeAuthScreen({
  status,
  onFinishedOffline,
  onAuthenticatedComplete,
}: {
  status: VaultStatus;
  onFinishedOffline: () => Promise<void>;
  onAuthenticatedComplete: (hasKeyConflict: boolean) => Promise<void>;
}) {
  const [serverUrl, setServerUrl] = useState(
    () => status.server_url || localStorage.getItem("mystreaks_server_url") || ""
  );
  const [authTab, setAuthTab] = useState<AuthTab>("google");
  const [localIsRegister, setLocalIsRegister] = useState(false);
  const [username, setUsername] = useState("");
  const [accountPassword, setAccountPassword] = useState("");

  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const [pendingAuth, setPendingAuth] = useState<BootstrapAuthDto | null>(null);
  const [offlineSetupMode, setOfflineSetupMode] = useState(false);

  // Vault creation / unlock state
  const [vaultPw, setVaultPw] = useState("");
  const [vaultConfirmPw, setVaultConfirmPw] = useState("");
  const [useRecoveryKey, setUseRecoveryKey] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState("");
  const [newVaultPw, setNewVaultPw] = useState("");
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState<string | null>(null);
  const [pendingAuthAfterRecovery, setPendingAuthAfterRecovery] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPlainHttp = serverUrl.trim().toLowerCase().startsWith("http://");

  const getDeviceName = () => `MyStreaks Desktop (${navigator.platform || "PC"})`;

  const saveServerPref = (url: string) => {
    const clean = url.trim();
    if (clean) localStorage.setItem("mystreaks_server_url", clean);
  };

  const handleGoogleLogin = async () => {
    setError(null);
    if (!serverUrl.trim()) {
      setError("Indica o URL do servidor CasaOS/Tailscale (ex: http://100.x.y.z:8443).");
      return;
    }
    saveServerPref(serverUrl);
    setLoading(true);
    try {
      const dto = await invoke<BootstrapAuthDto>("start_bootstrap_google_login", {
        serverUrl: serverUrl.trim(),
        googleClientId: clientId.trim() || null,
        googleClientSecret: clientSecret.trim() || null,
        deviceName: getDeviceName(),
      });
      saveServerPref(dto.server_url);

      if (status.is_initialized && status.is_unlocked) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: null,
        });
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }
      setPendingAuth(dto);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleLocalAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!serverUrl.trim()) {
      setError("Indica o URL do servidor CasaOS/Tailscale.");
      return;
    }
    if (!username.trim() || !accountPassword) {
      setError("Preenche o utilizador e a password da conta.");
      return;
    }
    if (localIsRegister && accountPassword.length < 8) {
      setError("A password da conta deve ter pelo menos 8 caracteres.");
      return;
    }
    saveServerPref(serverUrl);
    setLoading(true);
    try {
      const dto = await invoke<BootstrapAuthDto>("start_bootstrap_local_auth", {
        serverUrl: serverUrl.trim(),
        username: username.trim(),
        password: accountPassword,
        isRegister: localIsRegister,
        deviceName: getDeviceName(),
      });
      saveServerPref(dto.server_url);

      if (status.is_initialized && status.is_unlocked) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: null,
        });
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }
      setPendingAuth(dto);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleContinueOffline = async () => {
    setError(null);
    if (status.is_initialized && status.is_unlocked) {
      setLoading(true);
      try {
        await invoke("finish_welcome_offline");
        await onFinishedOffline();
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
      return;
    }
    setOfflineSetupMode(true);
  };

  const handleCompleteOfflineVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (status.is_initialized) {
        await invoke("unlock_vault", { password: vaultPw });
        await invoke("finish_welcome_offline");
        await onFinishedOffline();
      } else {
        if (vaultPw.length < 8) {
          setError("A Master Password deve ter pelo menos 8 caracteres.");
          setLoading(false);
          return;
        }
        if (vaultPw !== vaultConfirmPw) {
          setError("As passwords não coincidem.");
          setLoading(false);
          return;
        }
        const res = await invoke<SetupResponse>("setup_vault", { password: vaultPw });
        setPendingAuthAfterRecovery(false);
        setGeneratedRecoveryKey(res.recovery_key);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteAuthenticatedVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAuth) return;
    setError(null);
    setLoading(true);
    try {
      if (status.is_initialized) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: vaultPw,
        });
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }

      if (pendingAuth.has_remote_bundle) {
        await invoke("complete_bootstrap_remote_bundle", {
          secret: useRecoveryKey ? recoveryInput : vaultPw,
          useRecoveryKey,
          newPassword: useRecoveryKey && newVaultPw.trim() ? newVaultPw.trim() : null,
        });
        await onAuthenticatedComplete(false);
      } else {
        if (vaultPw.length < 8) {
          setError("A Master Password deve ter pelo menos 8 caracteres.");
          setLoading(false);
          return;
        }
        if (vaultPw !== vaultConfirmPw) {
          setError("As passwords não coincidem.");
          setLoading(false);
          return;
        }
        const res = await invoke<SetupResponse>("complete_bootstrap_new_vault", {
          password: vaultPw,
        });
        setPendingAuthAfterRecovery(true);
        setGeneratedRecoveryKey(res.recovery_key);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  if (generatedRecoveryKey) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-lg w-full rounded-2xl border border-amber-500/40 bg-slate-900 p-8 shadow-2xl space-y-5">
          <div className="flex items-center gap-3 text-amber-400">
            <KeyRound className="w-7 h-7" />
            <h1 className="text-xl font-bold text-white">Guarda a tua Recovery Key</h1>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            Se esqueceres a Master Password, esta chave única é a única forma de desencriptar
            os teus dados locais e na nuvem E2EE. Guarda-a num gestor de passwords.
          </p>
          <div className="rounded-xl bg-slate-950 border border-slate-700 p-4 font-mono text-base tracking-wider text-center text-amber-300 select-all">
            {generatedRecoveryKey}
          </div>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(generatedRecoveryKey);
              } catch {
                // ignore clipboard failure
              }
              setGeneratedRecoveryKey(null);
              if (pendingAuthAfterRecovery) {
                await onAuthenticatedComplete(false);
              } else {
                await onFinishedOffline();
              }
            }}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-3 font-medium text-white transition"
          >
            <CheckCircle2 className="w-5 h-5" />
            Já guardei (Copiar & Continuar)
          </button>
        </div>
      </div>
    );
  }

  // Step 2: Finish Vault Password / Remote Bundle Unlock
  if (pendingAuth || offlineSetupMode) {
    const isAuthFlow = pendingAuth !== null;
    const isRemoteAdopt = isAuthFlow && !status.is_initialized && pendingAuth.has_remote_bundle;
    const isExistingUnlock = status.is_initialized && !status.is_unlocked;

    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <form
          onSubmit={isAuthFlow ? handleCompleteAuthenticatedVault : handleCompleteOfflineVault}
          className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-2xl space-y-5"
        >
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/20 text-indigo-400">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">
                {isExistingUnlock
                  ? "Desbloquear Cofre Local"
                  : isRemoteAdopt
                    ? "Desencriptar Cofre da Conta"
                    : "Criar Master Password E2EE"}
              </h1>
              <p className="text-xs text-slate-400">
                {isAuthFlow
                  ? `Sessão: ${pendingAuth.email}`
                  : "Encriptação local AES-256-GCM sem conta na nuvem"}
              </p>
            </div>
          </div>

          {error && (
            <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-3 text-xs text-red-200">
              {error}
            </div>
          )}

          {isRemoteAdopt && (
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useRecoveryKey}
                onChange={(e) => setUseRecoveryKey(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              Usar Recovery Key em vez da Master Password
            </label>
          )}

          {isRemoteAdopt && useRecoveryKey ? (
            <>
              <input
                type="text"
                value={recoveryInput}
                onChange={(e) => setRecoveryInput(e.target.value)}
                placeholder="Recovery Key (XXXX-XXXX-...)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm font-mono text-white"
                required
              />
              <input
                type="password"
                value={newVaultPw}
                onChange={(e) => setNewVaultPw(e.target.value)}
                placeholder="Nova Master Password (opcional, 8+ chars)"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm text-white"
              />
            </>
          ) : (
            <>
              <input
                type="password"
                value={vaultPw}
                onChange={(e) => setVaultPw(e.target.value)}
                placeholder={
                  isRemoteAdopt
                    ? "Master Password original deste cofre"
                    : isExistingUnlock
                      ? "Master Password deste PC"
                      : "Nova Master Password (mín. 8 caracteres)"
                }
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm text-white"
                required
                autoFocus
              />
              {!isExistingUnlock && !isRemoteAdopt && (
                <input
                  type="password"
                  value={vaultConfirmPw}
                  onChange={(e) => setVaultConfirmPw(e.target.value)}
                  placeholder="Confirmar Master Password"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm text-white"
                  required
                />
              )}
            </>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                setPendingAuth(null);
                setOfflineSetupMode(false);
                setError(null);
                setVaultPw("");
                setVaultConfirmPw("");
                await invoke("cancel_bootstrap_auth").catch(() => {});
              }}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300"
            >
              Voltar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition"
            >
              {loading ? "A processar..." : "Continuar"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
      <div className="max-w-lg w-full rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-2xl space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/20 text-indigo-400">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-white">Bem-vindo ao MyStreaks</h1>
              <p className="text-xs text-slate-400">
                Escolhe como queres iniciar sessão ou continuar apenas neste PC.
              </p>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-3 text-xs text-red-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        {/* Server URL shared by Google & Local Server account */}
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">
            Endereço do Servidor (CasaOS / Tailscale)
          </label>
          <input
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="http://100.x.y.z:8443"
            className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
          />
          {isPlainHttp && (
            <p className="text-[11px] text-amber-400 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Ligação HTTP recomendada apenas dentro da tua rede VPN Tailscale.
            </p>
          )}
        </div>

        {/* Method Switcher */}
        <div className="grid grid-cols-2 rounded-xl bg-slate-950 p-1 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => {
              setAuthTab("google");
              setError(null);
            }}
            className={`py-2 rounded-lg font-medium flex items-center justify-center gap-1.5 transition ${
              authTab === "google"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            Entrar com Google
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthTab("local");
              setError(null);
            }}
            className={`py-2 rounded-lg font-medium flex items-center justify-center gap-1.5 transition ${
              authTab === "local"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            Conta no Servidor
          </button>
        </div>

        {authTab === "google" ? (
          <div className="space-y-3">
            <button
              type="button"
              disabled={loading}
              onClick={handleGoogleLogin}
              className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition flex items-center justify-center gap-2"
            >
              <Cloud className="w-4 h-4" />
              {loading ? "A aguardar login no browser..." : "Entrar com Google (Browser)"}
            </button>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowAdvancedOAuth((v) => !v)}
                className="text-[11px] text-slate-400 hover:text-slate-200 underline"
              >
                {showAdvancedOAuth ? "Ocultar avançado" : "Avançado OAuth (opcional)"}
              </button>
            </div>
            {showAdvancedOAuth && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Desktop Client ID (opcional)"
                  className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder="Client Secret (opcional)"
                  className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleLocalAuth} className="space-y-3">
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => setLocalIsRegister(false)}
                className={`flex-1 py-1.5 rounded-lg border transition ${
                  !localIsRegister
                    ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200 font-medium"
                    : "border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                Já tenho conta
              </button>
              <button
                type="button"
                onClick={() => setLocalIsRegister(true)}
                className={`flex-1 py-1.5 rounded-lg border transition ${
                  localIsRegister
                    ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200 font-medium"
                    : "border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                Criar conta local no servidor
              </button>
            </div>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Nome de utilizador (ex: martim)"
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white"
              required
            />
            <input
              type="password"
              value={accountPassword}
              onChange={(e) => setAccountPassword(e.target.value)}
              placeholder={
                localIsRegister ? "Password da conta (mín. 8 caracteres)" : "Password da conta"
              }
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white"
              required
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition"
            >
              {loading
                ? "A autenticar..."
                : localIsRegister
                  ? "Criar Conta no Servidor"
                  : "Entrar com Conta Local"}
            </button>
          </form>
        )}

        <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <WifiOff className="w-3.5 h-3.5" />
            Usar apenas neste computador
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={handleContinueOffline}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-700 hover:border-slate-500 hover:bg-slate-800/70 text-xs font-medium text-slate-200 transition"
          >
            Avançar sem login
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
