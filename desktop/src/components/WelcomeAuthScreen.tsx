import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Flame,
  KeyRound,
  Lock,
  Upload,
  UserPlus,
  WifiOff,
  X,
} from "lucide-react";
import { TRANSLATIONS, type LangCode } from "../i18n";
import type {
  BootstrapAuthDto,
  ImportSummary,
  PublicAuthConfig,
  SyncConfigDto,
  VaultStatus,
} from "../types";

type SetupResponse = {
  recovery_key: string;
};

function isNonLocalPlainHttp(url: string): boolean {
  const clean = url.trim().toLowerCase();
  return (
    clean.startsWith("http://") &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(clean)
  );
}

export default function WelcomeAuthScreen({
  status,
  lang = "pt",
  onFinishedOffline,
  onAuthenticatedComplete,
}: {
  status: VaultStatus;
  lang?: LangCode;
  onFinishedOffline: () => Promise<void>;
  onAuthenticatedComplete: (hasKeyConflict: boolean) => Promise<void>;
}) {
  const t = TRANSLATIONS[lang];
  const [serverUrl, setServerUrl] = useState(
    () =>
      status.server_url ||
      localStorage.getItem("mystreaks_server_url") ||
      import.meta.env.VITE_DEFAULT_SERVER_URL ||
      ""
  );
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  // Modal for "Conta no Servidor (Criar / Entrar)" matching Android dialog
  const [showLocalModal, setShowLocalModal] = useState(false);
  const [localIsRegister, setLocalIsRegister] = useState(false);
  const [username, setUsername] = useState("");
  const [accountPassword, setAccountPassword] = useState("");

  const [pendingAuth, setPendingAuth] = useState<BootstrapAuthDto | null>(null);
  const [offlineSetupMode, setOfflineSetupMode] = useState(false);

  // Vault creation / unlock state
  const [vaultPw, setVaultPw] = useState("");
  const [vaultConfirmPw, setVaultConfirmPw] = useState("");
  const [useRecoveryKey, setUseRecoveryKey] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState("");
  const [newVaultPw, setNewVaultPw] = useState("");
  const [replaceExistingVault, setReplaceExistingVault] = useState(false);
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState<string | null>(null);
  const [pendingAuthAfterRecovery, setPendingAuthAfterRecovery] = useState(false);

  const [selectedBackupPath, setSelectedBackupPath] = useState<string | null>(null);
  const [importedSummary, setImportedSummary] = useState<ImportSummary | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localRegistrationEnabled, setLocalRegistrationEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    const trimmed = serverUrl.trim();
    if (!trimmed) {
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
  }, [serverUrl]);

  const pickBackupJson = async () => {
    setError(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "MyStreaks Backup JSON", extensions: ["json"] }],
      });
      if (selected && !Array.isArray(selected)) {
        setSelectedBackupPath(selected);
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const applyPendingBackupIfSelected = async () => {
    if (!selectedBackupPath) return;
    const sum = await invoke<ImportSummary>("import_android_backup", {
      filePath: selectedBackupPath,
    });
    setImportedSummary(sum);
    setSelectedBackupPath(null);
  };

  const cleanUrl = serverUrl.trim();
  const isHttps = cleanUrl.toLowerCase().startsWith("https://");
  const isPlainHttp = isNonLocalPlainHttp(cleanUrl);

  const getDeviceName = () => `MyStreaks Desktop (${navigator.platform || "PC"})`;

  const saveServerPref = (url: string) => {
    const clean = url.trim();
    if (clean) localStorage.setItem("mystreaks_server_url", clean);
  };

  const buildHttpCandidate = (url: string) => {
    const withoutScheme = url.replace(/^https:\/\//i, "");
    return withoutScheme.includes(":")
      ? `http://${withoutScheme}`
      : `http://${withoutScheme}:8443`;
  };

  const handleGoogleLogin = async (overrideUrl?: string) => {
    const targetUrl = (overrideUrl ?? serverUrl).trim();
    setError(null);
    if (!targetUrl) {
      setError("Indica o URL do servidor CasaOS/Tailscale (ex: http://100.x.y.z:8443).");
      return;
    }
    if (overrideUrl) setServerUrl(overrideUrl);
    saveServerPref(targetUrl);
    setLoading(true);
    try {
      const dto = await invoke<BootstrapAuthDto>("start_bootstrap_google_login", {
        serverUrl: targetUrl,
        googleClientId: clientId.trim() || null,
        googleClientSecret: clientSecret.trim() || null,
        deviceName: getDeviceName(),
      });
      saveServerPref(dto.server_url);
      setServerUrl(dto.server_url);

      if (status.is_initialized && status.is_unlocked) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: null,
        });
        await applyPendingBackupIfSelected();
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }
      setReplaceExistingVault(false);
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
    if (!cleanUrl) {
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
    saveServerPref(cleanUrl);
    setLoading(true);
    try {
      const dto = await invoke<BootstrapAuthDto>("start_bootstrap_local_auth", {
        serverUrl: cleanUrl,
        username: username.trim(),
        password: accountPassword,
        isRegister: localIsRegister,
        deviceName: getDeviceName(),
      });
      saveServerPref(dto.server_url);
      setServerUrl(dto.server_url);
      setShowLocalModal(false);
      setAccountPassword("");

      if (status.is_initialized && status.is_unlocked) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: null,
        });
        await applyPendingBackupIfSelected();
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }
      setReplaceExistingVault(false);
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
        await applyPendingBackupIfSelected();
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
        await applyPendingBackupIfSelected();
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
        await applyPendingBackupIfSelected();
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
      if (status.is_initialized && !replaceExistingVault) {
        const cfg = await invoke<SyncConfigDto>("complete_bootstrap_existing_vault", {
          password: vaultPw,
        });
        try {
          await applyPendingBackupIfSelected();
        } catch (impErr) {
          setError(`Cofre ligado, mas falhou a importação do backup JSON: ${String(impErr)}`);
        }
        await onAuthenticatedComplete(cfg.key_bundle_conflict);
        return;
      }

      if (pendingAuth.has_remote_bundle) {
        await invoke("complete_bootstrap_remote_bundle", {
          secret: useRecoveryKey ? recoveryInput : vaultPw,
          useRecoveryKey,
          newPassword: useRecoveryKey && newVaultPw.trim() ? newVaultPw.trim() : null,
          replaceExisting: replaceExistingVault,
        });
        try {
          await applyPendingBackupIfSelected();
        } catch (impErr) {
          setError(`Cofre restaurado, mas falhou a importação do backup JSON: ${String(impErr)}`);
        }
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
        try {
          await applyPendingBackupIfSelected();
        } catch (impErr) {
          setError(`Cofre criado, mas falhou a importação do backup JSON: ${String(impErr)}`);
        }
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
            os teus dados locais e na nuvem E2EE. Guarda-a num local seguro.
          </p>
          <div className="rounded-xl bg-slate-950 border border-slate-700 p-4 font-mono text-base tracking-wider text-center text-amber-300 select-all">
            {generatedRecoveryKey}
          </div>
          {importedSummary && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300">
              Backup Android importado: <strong>{importedSummary.streaks}</strong> streaks,{" "}
              <strong>{importedSummary.tasks}</strong> tarefas,{" "}
              <strong>{importedSummary.lists}</strong> listas e{" "}
              <strong>{importedSummary.diary_entries}</strong> entradas de diário.
            </div>
          )}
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
    const isRemoteAdopt =
      isAuthFlow &&
      pendingAuth.has_remote_bundle &&
      (!status.is_initialized || replaceExistingVault);
    const isExistingUnlock = status.is_initialized && !status.is_unlocked && !replaceExistingVault;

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

          {isAuthFlow && isExistingUnlock && pendingAuth.has_remote_bundle && (
            <button
              type="button"
              onClick={() => {
                setReplaceExistingVault(true);
                setError(null);
                setVaultPw("");
              }}
              className="w-full text-left text-[11px] text-amber-300 hover:text-amber-200 underline"
            >
              Ou substituir o cofre antigo deste PC pelo cofre da conta do servidor
            </button>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-300">
                Base de dados inicial (Backup Android .json)
              </span>
              {selectedBackupPath && (
                <button
                  type="button"
                  onClick={() => setSelectedBackupPath(null)}
                  className="text-[11px] text-slate-400 hover:text-white"
                >
                  Limpar
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={pickBackupJson}
              className="w-full flex items-center justify-center gap-2 rounded-lg border border-slate-700 hover:border-indigo-500/60 hover:bg-slate-800/70 px-3 py-2 text-xs font-medium text-slate-200 transition"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">
                {selectedBackupPath
                  ? selectedBackupPath.split(/[/\\]/).pop()
                  : "Selecionar MyStreaks_Backup.json (opcional)"}
              </span>
            </button>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                setPendingAuth(null);
                setOfflineSetupMode(false);
                setReplaceExistingVault(false);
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
      <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-7 shadow-2xl space-y-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Flame className="w-6 h-6 text-orange-500" />
            <h1 className="text-2xl font-bold text-white tracking-tight">MyStreaks</h1>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Escolhe como queres iniciar sessão para sincronizar os teus hábitos, tarefas e diário de
            forma encriptada, ou avança apenas neste computador.
          </p>
        </div>

        {/* Server URL */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-300">
            URL Tailscale (ex: http://100.x.y.z:8443)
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
              Ligação HTTP — recomendada apenas dentro da tua rede VPN Tailscale.
            </p>
          )}
        </div>

        {error && (
          <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-3 text-xs text-red-200 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span className="break-words">{error}</span>
            </div>
            {isHttps && (
              <button
                type="button"
                onClick={() => handleGoogleLogin(buildHttpCandidate(cleanUrl))}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-[11px] font-medium text-white"
              >
                Tentar HTTP ({buildHttpCandidate(cleanUrl)})
              </button>
            )}
          </div>
        )}

        {/* Stacked actions matching Android WelcomeAuthActivity */}
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => handleGoogleLogin()}
            className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition flex items-center justify-center gap-2"
          >
            <Cloud className="w-4 h-4" />
            {loading ? "A aguardar login no browser..." : "Entrar com Google"}
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setError(null);
              setShowLocalModal(true);
            }}
            className="w-full rounded-xl border border-slate-700 hover:border-slate-500 hover:bg-slate-800/70 disabled:opacity-50 px-4 py-2.5 text-sm font-medium text-slate-100 transition flex items-center justify-center gap-2"
          >
            <UserPlus className="w-4 h-4 text-indigo-400" />
            Conta no Servidor (Criar / Entrar)
          </button>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowAdvancedOAuth((v) => !v)}
              className="text-[11px] text-slate-400 hover:text-slate-200 underline"
            >
              {showAdvancedOAuth ? "Ocultar avançado" : "Client ID opcional"}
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

        <div className="border-t border-slate-800 pt-4 space-y-2.5">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-300">
                Já tens dados do Android? (Opcional)
              </span>
              {selectedBackupPath && (
                <button
                  type="button"
                  onClick={() => setSelectedBackupPath(null)}
                  className="text-[11px] text-slate-400 hover:text-white"
                >
                  Remover
                </button>
              )}
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={pickBackupJson}
              className="w-full rounded-lg border border-slate-700 hover:border-indigo-500/60 hover:bg-slate-800/70 disabled:opacity-50 px-3 py-2 text-xs font-medium text-slate-200 transition flex items-center justify-center gap-2"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">
                {selectedBackupPath
                  ? `Selecionado: ${selectedBackupPath.split(/[/\\]/).pop()}`
                  : "Importar Backup Android (.json) como base"}
              </span>
            </button>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={handleContinueOffline}
            className="w-full rounded-xl border border-slate-700 hover:border-slate-500 hover:bg-slate-800/70 px-4 py-2.5 text-sm font-medium text-slate-200 transition flex items-center justify-center gap-2"
          >
            <WifiOff className="w-4 h-4 text-slate-400" />
            Avançar sem login (Apenas Offline)
          </button>
        </div>
      </div>

      {/* Local Server Account Modal matching Android dialog */}
      {showLocalModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleLocalAuth}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-white">Conta no Servidor CasaOS</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Os teus dados continuam encriptados Zero-Knowledge; a conta gere a sessão no servidor.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowLocalModal(false);
                  setError(null);
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-2.5 text-xs text-red-200">
                {error}
              </div>
            )}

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
                Entrar
              </button>
              {localRegistrationEnabled !== false && (
                <button
                  type="button"
                  onClick={() => setLocalIsRegister(true)}
                  className={`flex-1 py-1.5 rounded-lg border transition ${
                    localIsRegister
                      ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200 font-medium"
                      : "border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  Criar Conta Local
                </button>
              )}
            </div>

            {localRegistrationEnabled === false && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-2.5 text-[11px] text-amber-300">
                {t.localRegDisabledNotice}
              </div>
            )}

            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="URL Servidor (ex: http://100.x.y.z:8443)"
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white"
              required
            />
            {isPlainHttp && (
              <p className="text-[11px] text-amber-400 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Ligação HTTP sem TLS — recomendada apenas dentro da tua rede VPN Tailscale.
              </p>
            )}
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Nome de utilizador"
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white"
              required
              autoFocus
            />
            <input
              type="password"
              value={accountPassword}
              onChange={(e) => setAccountPassword(e.target.value)}
              placeholder="Password da conta (mín. 8 caracteres)"
              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs text-white"
              required
            />

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowLocalModal(false);
                  setError(null);
                }}
                className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white"
              >
                {loading
                  ? "A autenticar..."
                  : localIsRegister
                    ? "Criar Conta e Entrar"
                    : "Continuar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
