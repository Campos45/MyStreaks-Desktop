export type LangCode = "pt" | "en" | "es" | "it" | "de" | "tr";

export const LANGUAGES: { code: LangCode; label: string }[] = [
  { code: "pt", label: "Português" },
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "it", label: "Italiano" },
  { code: "de", label: "Deutsch" },
  { code: "tr", label: "Türkçe" },
];

export const TRANSLATIONS: Record<
  LangCode,
  {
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
  }
> = {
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
  },
};
