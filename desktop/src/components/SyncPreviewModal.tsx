import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { DATE_LOCALES, type LangCode } from "../i18n";
import type { SyncPreviewDto, SyncPreviewItemDto, SyncResultDto } from "../types";

export default function SyncPreviewModal({
  lang,
  onClose,
  onSynced,
}: {
  lang: LangCode;
  onClose: () => void;
  onSynced: (res: SyncResultDto) => Promise<void>;
}) {
  const locale = DATE_LOCALES[lang] || "pt-PT";
  const [preview, setPreview] = useState<SyncPreviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRisk, setConfirmRisk] = useState(false);
  const [forceOverwriteOlder, setForceOverwriteOlder] = useState(false);
  const [checkpointSaved, setCheckpointSaved] = useState<string | null>(null);

  const loadPreview = async () => {
    setLoading(true);
    setError(null);
    setConfirmRisk(false);
    try {
      const data = await invoke<SyncPreviewDto>("get_sync_preview");
      setPreview(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const [syncedConfirmed, setSyncedConfirmed] = useState(false);

  useEffect(() => {
    invoke("set_auto_sync_paused", { paused: true }).catch(() => {});
    loadPreview();
  }, []);

  const hasRisk =
    preview !== null &&
    (preview.remote_older_count > 0 ||
      preview.pull_delete_count >= 3 ||
      preview.risk_warnings.length > 0);

  const needsRiskCheck =
    preview !== null &&
    (preview.remote_older_count > 0 || preview.pull_delete_count >= 3);

  const handleClose = () => {
    // Only resume background auto-sync if user synced OR there is no unacknowledged rollback risk
    if (syncedConfirmed || !needsRiskCheck) {
      invoke("set_auto_sync_paused", { paused: false }).catch(() => {});
    }
    onClose();
  };

  const handleSaveCheckpoint = async () => {
    setError(null);
    try {
      await invoke("create_local_checkpoint", {
        reason: "Checkpoint manual antes de sincronizar",
      });
      setCheckpointSaved("Ponto de restauro local encriptado guardado.");
    } catch (err) {
      setError(String(err));
    }
  };

  const handleConfirmSync = async () => {
    if (needsRiskCheck && !confirmRisk) return;
    setSyncing(true);
    setError(null);
    try {
      const res = await invoke<SyncResultDto>("sync_now_with_options", {
        forceOverwriteOlder,
      });
      setSyncedConfirmed(true);
      invoke("set_auto_sync_paused", { paused: false }).catch(() => {});
      await onSynced(res);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSyncing(false);
    }
  };

  const actionBadge = (item: SyncPreviewItemDto) => {
    switch (item.action) {
      case "pull_new":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            <ArrowDownCircle className="w-3 h-3" /> Novo do servidor
          </span>
        );
      case "pull_update":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
            <ArrowDownCircle className="w-3 h-3" /> Atualizar local
          </span>
        );
      case "older_remote":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-500/20 text-red-300 border border-red-500/40">
            <AlertTriangle className="w-3 h-3" /> Mais antigo no servidor
          </span>
        );
      case "pull_delete":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40">
            <Trash2 className="w-3 h-3" /> Eliminar local
          </span>
        );
      case "conflict":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/20 text-amber-200 border border-amber-500/40">
            <ShieldAlert className="w-3 h-3" /> Conflito
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/30">
            <ArrowUpCircle className="w-3 h-3" /> Enviar para servidor
          </span>
        );
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
      <div className="max-w-2xl w-full max-h-[88vh] flex flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="p-5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {hasRisk ? (
              <ShieldAlert className="w-6 h-6 text-amber-400 shrink-0" />
            ) : (
              <ShieldCheck className="w-6 h-6 text-indigo-400 shrink-0" />
            )}
            <div>
              <h3 className="text-base font-semibold text-white">
                Pré-visualizar Sincronização entre Dispositivos
              </h3>
              <p className="text-xs text-slate-400">
                Analisa a data da última sincronização e os dados antes de aplicar alterações.
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="text-slate-400 hover:text-white p-1"
            title="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
              <RefreshCw className="w-4 h-4 animate-spin text-indigo-400" />
              A desencriptar e comparar alterações do servidor...
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-950/60 border border-red-500/40 p-3 text-xs text-red-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <div className="flex-1">{error}</div>
              <button
                onClick={loadPreview}
                className="px-2.5 py-1 rounded-lg bg-red-900/60 hover:bg-red-800 text-white text-[11px]"
              >
                Tentar novamente
              </button>
            </div>
          )}

          {checkpointSaved && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-2.5 text-xs text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {checkpointSaved}
            </div>
          )}

          {preview && !loading && (
            <>
              {/* Last sync metadata card */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-white">
                    <Clock className="w-4 h-4 text-indigo-400" />
                    <span>
                      Última sincronização no servidor:{" "}
                      <span className="text-indigo-300">
                        {preview.last_sync_at
                          ? new Date(preview.last_sync_at).toLocaleString(locale)
                          : "Sem sincronizações anteriores"}
                      </span>
                    </span>
                  </div>
                  <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                    Rev. servidor #{preview.server_latest_revision} • Local #{preview.local_revision}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                  <span>
                    Último dispositivo:{" "}
                    <strong className="text-slate-200">
                      {preview.last_sync_device || "Outro dispositivo"}
                    </strong>
                  </span>
                  <span>
                    Servidor: <strong className="text-slate-200">{preview.server_active_records}</strong> ativos ({preview.server_deleted_records} apagados)
                  </span>
                  <span>
                    Este dispositivo: <strong className="text-slate-200">{preview.local_active_records}</strong> ativos
                  </span>
                </div>
              </div>

              {/* Numeric counters */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="text-lg font-bold text-sky-300">{preview.push_count}</div>
                  <div className="text-[11px] text-slate-400">A enviar</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="text-lg font-bold text-emerald-300">{preview.pull_new_count}</div>
                  <div className="text-[11px] text-slate-400">Novos</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="text-lg font-bold text-indigo-300">{preview.pull_update_count}</div>
                  <div className="text-[11px] text-slate-400">Atualizações</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="text-lg font-bold text-amber-300">{preview.pull_delete_count}</div>
                  <div className="text-[11px] text-slate-400">Eliminações</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="text-lg font-bold text-red-300">
                    {preview.remote_older_count + preview.conflict_count}
                  </div>
                  <div className="text-[11px] text-slate-400">Alertas</div>
                </div>
              </div>

              {/* Anti-rollback warnings */}
              {preview.risk_warnings.length > 0 && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                    Proteção Anti-Regressão Ativada
                  </div>
                  <ul className="list-disc pl-5 space-y-1 text-xs text-amber-100/90">
                    {preview.risk_warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                  {needsRiskCheck && (
                    <label className="flex items-start gap-2 pt-2 border-t border-amber-500/20 text-xs text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmRisk}
                        onChange={(e) => setConfirmRisk(e.target.checked)}
                        className="mt-0.5 rounded border-slate-700 bg-slate-950"
                      />
                      <span>
                        Confirmo que revi os itens abaixo e pretendo aplicar esta versão
                        (será criado um ponto de restauro automático antes de alterar os dados).
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Itemized preview */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Pré-visualização dos Dados ({preview.items.length})
                  </h4>
                  <button
                    onClick={loadPreview}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" /> Atualizar
                  </button>
                </div>

                {preview.items.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
                    Tudo atualizado! Não existem alterações pendentes entre este dispositivo e o servidor.
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                    {preview.items.map((item) => (
                      <div
                        key={`${item.entity_type}:${item.sync_id}:${item.action}`}
                        className={`rounded-xl border px-3 py-2 text-xs flex items-center justify-between gap-3 ${
                          item.is_older_than_local
                            ? "border-red-500/40 bg-red-950/20"
                            : "border-slate-800 bg-slate-950/60"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-white truncate max-w-[220px]">
                              {item.label}
                            </span>
                            {actionBadge(item)}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{item.summary}</div>
                        </div>
                        <div className="text-right text-[10px] text-slate-400 shrink-0">
                          <div>{new Date(item.updated_at).toLocaleString(locale)}</div>
                          {item.local_updated_at && item.is_older_than_local && (
                            <div className="text-red-300">
                              Local: {new Date(item.local_updated_at).toLocaleString(locale)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {preview.push_count > 0 && (
                <label className="flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={forceOverwriteOlder}
                    onChange={(e) => setForceOverwriteOlder(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-950"
                  />
                  Forçar envio de registos locais mesmo se mais antigos no servidor (evitar conflitos)
                </label>
              )}
            </>
          )}
        </div>

        <div className="p-4 border-t border-slate-800 bg-slate-950/50 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleSaveCheckpoint}
            disabled={loading || syncing}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 disabled:opacity-50"
          >
            Guardar Ponto de Restauro
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
            >
              Agora não
            </button>
            <button
              type="button"
              disabled={loading || syncing || !preview || (needsRiskCheck && !confirmRisk)}
              onClick={handleConfirmSync}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "A sincronizar..." : "Confirmar e Sincronizar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
