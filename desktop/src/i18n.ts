export type LangCode = "pt" | "en" | "es" | "it" | "de" | "tr";

export const LANGUAGES: { code: LangCode; label: string }[] = [
  { code: "pt", label: "Português" },
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "it", label: "Italiano" },
  { code: "de", label: "Deutsch" },
  { code: "tr", label: "Türkçe" },
];

export const DATE_LOCALES: Record<LangCode, string> = {
  pt: "pt-PT",
  en: "en-US",
  es: "es-ES",
  it: "it-IT",
  de: "de-DE",
  tr: "tr-TR",
};

export interface TranslationDict {
  streaks: string;
  tasks: string;
  week: string;
  diary: string;
  lists: string;
  settings: string;
  lockVault: string;
  conflicts: string;
  medals: string;
  logs: string;
  theme: string;
  language: string;
  syncNow: string;
  synced: string;
  offline: string;
  syncError: string;
  save: string;
  cancel: string;
  edit: string;
  delete: string;
  restore: string;
  undo: string;
  search: string;
  archived: string;
  trash: string;
  emptyTrash: string;
  deletedNotice: string;
  allTags: string;
  allPriorities: string;
  keepLocal: string;
  keepRemote: string;
  mergeDates: string;
  applyResolution: string;
  keyConflictTitle: string;
  keyConflictDesc: string;
  adoptServerKey: string;
  devicesTitle: string;
  revokeDevice: string;
  restoreSlot: string;
  autoUnlockLabel: string;
  autoLockLabel: string;
  never: string;
  minutes: string;
}

export const TRANSLATIONS: Record<LangCode, TranslationDict> = {
  pt: {
    streaks: "Streaks",
    tasks: "Tarefas",
    week: "Semana",
    diary: "Diário",
    lists: "Listas",
    settings: "Definições",
    lockVault: "Bloquear Cofre",
    conflicts: "Conflitos",
    medals: "Medalhas & Troféus",
    logs: "Logs de Atividade",
    theme: "Tema",
    language: "Idioma",
    syncNow: "Sincronizar Agora",
    synced: "Sincronizado",
    offline: "Offline",
    syncError: "Erro sync",
    save: "Guardar",
    cancel: "Cancelar",
    edit: "Editar",
    delete: "Eliminar",
    restore: "Restaurar",
    undo: "Desfazer",
    search: "Pesquisar...",
    archived: "Arquivadas",
    trash: "Lixeira",
    emptyTrash: "A lixeira está vazia.",
    deletedNotice: "Item movido para a lixeira.",
    allTags: "Todas as Tags",
    allPriorities: "Todas Prioridades",
    keepLocal: "Manter Local",
    keepRemote: "Usar Servidor",
    mergeDates: "Fundir Datas (União)",
    applyResolution: "Aplicar Resolução",
    keyConflictTitle: "Chave de Encriptação Diferente no Servidor",
    keyConflictDesc:
      "A sua conta já possui um Key-Bundle encriptado noutro dispositivo. Adote a chave do servidor com a palavra-passe mestra original ou chave de recuperação para sincronizar.",
    adoptServerKey: "Adotar Chave do Servidor",
    devicesTitle: "Dispositivos Associados",
    revokeDevice: "Revogar",
    restoreSlot: "Restaurar Slot",
    autoUnlockLabel: "Auto-desbloqueio ao iniciar",
    autoLockLabel: "Bloqueio por inatividade",
    never: "Nunca",
    minutes: "min",
  },
  en: {
    streaks: "Streaks",
    tasks: "Tasks",
    week: "Week",
    diary: "Diary",
    lists: "Lists",
    settings: "Settings",
    lockVault: "Lock Vault",
    conflicts: "Conflicts",
    medals: "Medals & Trophies",
    logs: "Activity Logs",
    theme: "Theme",
    language: "Language",
    syncNow: "Sync Now",
    synced: "Synced",
    offline: "Offline",
    syncError: "Sync error",
    save: "Save",
    cancel: "Cancel",
    edit: "Edit",
    delete: "Delete",
    restore: "Restore",
    undo: "Undo",
    search: "Search...",
    archived: "Archived",
    trash: "Trash",
    emptyTrash: "Trash is empty.",
    deletedNotice: "Moved to trash.",
    allTags: "All Tags",
    allPriorities: "All Priorities",
    keepLocal: "Keep Local",
    keepRemote: "Use Server",
    mergeDates: "Merge Dates (Union)",
    applyResolution: "Apply Resolution",
    keyConflictTitle: "Server Encryption Key Mismatch",
    keyConflictDesc:
      "Your account already has a Key-Bundle from another device. Adopt the server key with your original master password or recovery key to sync.",
    adoptServerKey: "Adopt Server Key",
    devicesTitle: "Linked Devices",
    revokeDevice: "Revoke",
    restoreSlot: "Restore Slot",
    autoUnlockLabel: "Auto-unlock on launch",
    autoLockLabel: "Auto-lock inactivity timeout",
    never: "Never",
    minutes: "min",
  },
  es: {
    streaks: "Rachas",
    tasks: "Tareas",
    week: "Semana",
    diary: "Diario",
    lists: "Listas",
    settings: "Ajustes",
    lockVault: "Bloquear Bóveda",
    conflicts: "Conflictos",
    medals: "Medallas y Trofeos",
    logs: "Registros",
    theme: "Tema",
    language: "Idioma",
    syncNow: "Sincronizar Ahora",
    synced: "Sincronizado",
    offline: "Sin conexión",
    syncError: "Error sync",
    save: "Guardar",
    cancel: "Cancelar",
    edit: "Editar",
    delete: "Eliminar",
    restore: "Restaurar",
    undo: "Deshacer",
    search: "Buscar...",
    archived: "Archivadas",
    trash: "Papelera",
    emptyTrash: "La papelera está vacía.",
    deletedNotice: "Movido a la papelera.",
    allTags: "Todas las Etiquetas",
    allPriorities: "Todas Prioridades",
    keepLocal: "Mantener Local",
    keepRemote: "Usar Servidor",
    mergeDates: "Unir Fechas",
    applyResolution: "Aplicar Resolución",
    keyConflictTitle: "Clave diferente en el servidor",
    keyConflictDesc:
      "Tu cuenta ya tiene una clave cifrada de otro dispositivo. Adopta la clave del servidor con tu contraseña maestra o clave de recuperación.",
    adoptServerKey: "Adoptar Clave del Servidor",
    devicesTitle: "Dispositivos Vinculados",
    revokeDevice: "Revocar",
    restoreSlot: "Restaurar Slot",
    autoUnlockLabel: "Desbloqueo automático al iniciar",
    autoLockLabel: "Bloqueo por inactividad",
    never: "Nunca",
    minutes: "min",
  },
  it: {
    streaks: "Serie",
    tasks: "Attività",
    week: "Settimana",
    diary: "Diario",
    lists: "Liste",
    settings: "Impostazioni",
    lockVault: "Blocca Cassaforte",
    conflicts: "Conflitti",
    medals: "Medaglie e Trofei",
    logs: "Log Attività",
    theme: "Tema",
    language: "Lingua",
    syncNow: "Sincronizza Ora",
    synced: "Sincronizzato",
    offline: "Offline",
    syncError: "Errore sync",
    save: "Salva",
    cancel: "Annulla",
    edit: "Modifica",
    delete: "Elimina",
    restore: "Ripristina",
    undo: "Annulla",
    search: "Cerca...",
    archived: "Archiviate",
    trash: "Cestino",
    emptyTrash: "Il cestino è vuoto.",
    deletedNotice: "Spostato nel cestino.",
    allTags: "Tutti i Tag",
    allPriorities: "Tutte le Priorità",
    keepLocal: "Mantieni Locale",
    keepRemote: "Usa Server",
    mergeDates: "Unisci Date",
    applyResolution: "Applica Risoluzione",
    keyConflictTitle: "Chiave diversa sul server",
    keyConflictDesc:
      "Il tuo account ha già un Key-Bundle da un altro dispositivo. Adotta la chiave del server per sincronizzare.",
    adoptServerKey: "Adotta Chiave Server",
    devicesTitle: "Dispositivi Collegati",
    revokeDevice: "Revoca",
    restoreSlot: "Ripristina Slot",
    autoUnlockLabel: "Sblocco automatico all'avvio",
    autoLockLabel: "Blocco per inattività",
    never: "Mai",
    minutes: "min",
  },
  de: {
    streaks: "Serien",
    tasks: "Aufgaben",
    week: "Woche",
    diary: "Tagebuch",
    lists: "Listen",
    settings: "Einstellungen",
    lockVault: "Tresor sperren",
    conflicts: "Konflikte",
    medals: "Medaillen",
    logs: "Aktivitätsprotokoll",
    theme: "Design",
    language: "Sprache",
    syncNow: "Jetzt synchronisieren",
    synced: "Synchronisiert",
    offline: "Offline",
    syncError: "Sync-Fehler",
    save: "Speichern",
    cancel: "Abbrechen",
    edit: "Bearbeiten",
    delete: "Löschen",
    restore: "Wiederherstellen",
    undo: "Rückgängig",
    search: "Suchen...",
    archived: "Archiviert",
    trash: "Papierkorb",
    emptyTrash: "Papierkorb ist leer.",
    deletedNotice: "In den Papierkorb verschoben.",
    allTags: "Alle Tags",
    allPriorities: "Alle Prioritäten",
    keepLocal: "Lokal behalten",
    keepRemote: "Server verwenden",
    mergeDates: "Daten zusammenführen",
    applyResolution: "Lösung anwenden",
    keyConflictTitle: "Abweichender Server-Schlüssel",
    keyConflictDesc:
      "Ihr Konto besitzt bereits ein Schlüssel-Paket von einem anderen Gerät. Übernehmen Sie den Server-Schlüssel.",
    adoptServerKey: "Server-Schlüssel übernehmen",
    devicesTitle: "Verknüpfte Geräte",
    revokeDevice: "Widerrufen",
    restoreSlot: "Slot wiederherstellen",
    autoUnlockLabel: "Automatisch beim Start entsperren",
    autoLockLabel: "Automatische Sperre nach Inaktivität",
    never: "Nie",
    minutes: "Min.",
  },
  tr: {
    streaks: "Seriler",
    tasks: "Görevler",
    week: "Hafta",
    diary: "Günlük",
    lists: "Listeler",
    settings: "Ayarlar",
    lockVault: "Kasayı Kilitle",
    conflicts: "Çakışmalar",
    medals: "Madalyalar",
    logs: "Etkinlik Kayıtları",
    theme: "Tema",
    language: "Dil",
    syncNow: "Şimdi Eşitle",
    synced: "Eşitlendi",
    offline: "Çevrimdışı",
    syncError: "Eşitleme hatası",
    save: "Kaydet",
    cancel: "İptal",
    edit: "Düzenle",
    delete: "Sil",
    restore: "Geri Yükle",
    undo: "Geri Al",
    search: "Ara...",
    archived: "Arşivlenenler",
    trash: "Çöp Kutusu",
    emptyTrash: "Çöp kutusu boş.",
    deletedNotice: "Çöp kutusuna taşındı.",
    allTags: "Tüm Etiketler",
    allPriorities: "Tüm Öncelikler",
    keepLocal: "Yereli Koru",
    keepRemote: "Sunucuyu Kullan",
    mergeDates: "Tarihleri Birleştir",
    applyResolution: "Çözümü Uygula",
    keyConflictTitle: "Sunucu Şifreleme Anahtarı Farklı",
    keyConflictDesc:
      "Hesabınızda başka bir cihazdan gelen bir anahtar paketi var. Eşitlemek için sunucu anahtarını benimseyin.",
    adoptServerKey: "Sunucu Anahtarını Benimse",
    devicesTitle: "Bağlı Cihazlar",
    revokeDevice: "İptal Et",
    restoreSlot: "Yedeği Geri Yükle",
    autoUnlockLabel: "Başlangıçta otomatik kilit aç",
    autoLockLabel: "Hareketsizlikte kilitleme",
    never: "Asla",
    minutes: "dk",
  },
};
