// Admin area, libraries, API keys, passkeys, notifications and workflows.
import { call } from './client';
import { E } from './endpoints';
import type {
  AdminConfig,
  ApiKey,
  CalendarHeatmap,
  DbTablePage,
  DbTableSummary,
  Library,
  Notification,
  Passkey,
  Preferences,
  Session,
  User,
  Workflow,
} from './types';

// --- system config ---------------------------------------------------------
export const getAdminConfig = () => call<AdminConfig>(E.admin.config);
export const getAdminDefaults = () => call<AdminConfig>(E.admin.defaults);
export const saveAdminConfig = (body: AdminConfig) => call<AdminConfig>(E.admin.saveConfig, { body });

// --- housekeeping jobs (System settings > Jobs) ---------------------------------
export interface JobInfo {
  id: string;
  name: string;
  text: string;
  /**
   * 'idle' = never run; 'waiting' = in the run, its turn has not come yet; 'stopping' = Stop was pressed, it ends at its next
   * safe point; 'stopped' = it ended because it was stopped, or was taken out of the run before it started; 'paused' = a file was
   * being uploaded, so it stepped aside and the server starts it again when the uploads are over (Stop cancels that).
   */
  state: 'idle' | 'waiting' | 'running' | 'stopping' | 'paused' | 'done' | 'failed' | 'stopped';
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  /** What a finished job has to tell, e.g. "Created 12 previews" (English, written by the server). */
  note?: string;
  /** How far the running job is: `done` of `total` (what it counts depends on the job). Only while it runs; absent for a job that has no total, and once it ended. */
  progress?: { done: number; total: number };
}
/** `jobs` are in the order they run. A run goes on in the background: ask again until `running` is false. */
export interface JobsStatus {
  running: boolean;
  jobs: JobInfo[];
}
export const getJobs = () => call<JobsStatus>(E.admin.jobs);
/** All jobs, one after another. Answers 409 while a run is going. */
export const runAllJobs = () => call<JobsStatus>(E.admin.runJobs);
export const runOneJob = (id: string) => call<JobsStatus>(E.admin.runJob, { params: { id } });
/** Stop the whole run: the jobs that wait are taken out of it, the running one ends at its next safe point. Answers 409 when nothing runs. */
export const stopAllJobs = () => call<JobsStatus>(E.admin.stopJobs);
/** Stop one job: if it waits it is taken out of the run, if it runs it ends at its next safe point and the run goes on with the next. */
export const stopOneJob = (id: string) => call<JobsStatus>(E.admin.stopJob, { params: { id } });

// --- import files (the server's data/import-files folder) --------------------
export interface FolderFile {
  name: string;
  size: number;
  modifiedAt: string;
  supported: boolean;
}
export interface ImportResult {
  status: 'uploaded' | 'duplicate' | 'unsupported' | 'waiting' | 'failed';
  assetId?: string;
  message?: string;
}
export const getImportFiles = () => call<{ folder: string; files: FolderFile[] }>(E.admin.importFiles);
export const importFile = (userId: string, name: string) => call<ImportResult>(E.admin.importFile, { body: { userId, name } });

// --- the database, read-only ------------------------------------------------
export const getDbTables = () => call<{ tables: DbTableSummary[] }>(E.admin.dbTables);
export const getDbTable = (name: string, page: number, size: number) => call<DbTablePage>(E.admin.dbTable, { params: { name }, query: { page, size } });

// --- users ------------------------------------------------------------------
export interface UserInput {
  email?: string;
  name?: string;
  password?: string;
  isAdmin?: boolean;
  shouldChangePassword?: boolean;
  quotaSizeInBytes?: number | null;
}
export const getAdminUsers = (withDeleted = true) => call<User[]>(E.admin.users, { query: { withDeleted } });
export const getAdminUser = (id: string) => call<User>(E.admin.user, { params: { id } });
export const createAdminUser = (body: UserInput) => call<User>(E.admin.createUser, { body });
export const updateAdminUser = (id: string, body: UserInput) => call<User>(E.admin.updateUser, { params: { id }, body });
export const deleteAdminUser = (id: string, force = false) => call<User>(E.admin.deleteUser, { params: { id }, body: { force } });
export const restoreAdminUser = (id: string) => call<User>(E.admin.restoreUser, { params: { id } });
export const getAdminUserPreferences = (id: string) => call<Preferences>(E.admin.userPreferences, { params: { id } });
export const getAdminUserStatistics = (id: string) =>
  call<{ images: number; videos: number; total: number; usageByUser?: unknown[] }>(E.admin.userStatistics, { params: { id } });
export const getAdminUserSessions = (id: string) => call<Session[]>(E.admin.userSessions, { params: { id } });
export const getAdminUserHeatmap = (id: string, from: string, to: string) =>
  call<CalendarHeatmap>(E.admin.userHeatmap, { params: { id }, query: { from, to } });

// --- maintenance ------------------------------------------------------------
export const getIntegritySummary = () => call<Record<string, number>>(E.admin.integritySummary);
export const getIntegrityReport = (type: string, query: Record<string, unknown> = {}) =>
  call<{ items: Array<{ id: string; path: string; createdAt: string }>; nextCursor?: string }>(E.admin.integrityReport, { params: { type }, query });
export const deleteIntegrityItems = (type: string, ids: string[]) =>
  call(E.admin.integrityDelete, { params: { type }, body: { ids } });
export const getBackups = () => call<{ backups: Array<{ filename: string; filesize: number; timezone?: string }> }>(E.admin.backups);
export const createBackup = () => call(E.admin.createBackup);
export const deleteBackup = (name: string) => call(E.admin.deleteBackup, { params: { name } });
export const restoreBackup = (name: string) => call(E.admin.restoreBackup, { params: { name } });
export const restartServer = () => call(E.server.restart, { body: { action: 'restart' } });

// --- libraries --------------------------------------------------------------
export const getLibraries = () => call<Library[]>(E.libraries.list);
export const getLibrary = (id: string) => call<Library>(E.libraries.get, { params: { id } });
export const createLibrary = (body: Partial<Library>) => call<Library>(E.libraries.create, { body });
export const updateLibrary = (id: string, body: Partial<Library>) => call<Library>(E.libraries.update, { params: { id }, body });
export const deleteLibrary = (id: string) => call(E.libraries.delete, { params: { id } });
export const scanLibrary = (id: string) => call(E.libraries.scan, { params: { id } });
export const getLibraryStatistics = (id: string) =>
  call<{ photos: number; videos: number; total: number; usage: number }>(E.libraries.statistics, { params: { id } });

// --- API keys, passkeys -------------------------------------------------------------
export const getApiKeys = () => call<ApiKey[]>(E.apiKeys.list);
export const createApiKey = (body: { name: string; permissions: string[] }) =>
  call<{ apiKey: ApiKey; secret: string }>(E.apiKeys.create, { body });
export const updateApiKey = (id: string, body: { name?: string; permissions?: string[] }) =>
  call<ApiKey>(E.apiKeys.update, { params: { id }, body });
export const deleteApiKey = (id: string) => call(E.apiKeys.delete, { params: { id } });
export const getPasskeys = () => call<Passkey[]>(E.passkeys.list);
export const startPasskeyRegistration = () => call<Record<string, any>>(E.passkeys.start);
export const finishPasskeyRegistration = (body: Record<string, unknown>) => call<Passkey>(E.passkeys.finish, { body });
export const renamePasskey = (id: string, name: string) => call(E.passkeys.update, { params: { id }, body: { name } });
export const deletePasskey = (id: string) => call(E.passkeys.delete, { params: { id } });

// --- notifications ----------------------------------------------------------------
export const getNotifications = () => call<Notification[]>(E.notifications.list);
export const markNotificationRead = (id: string) => call(E.notifications.update, { params: { id }, body: { readAt: new Date().toISOString() } });
export const markAllNotificationsRead = () => call(E.notifications.markAllRead, { body: { ids: [], readAt: new Date().toISOString() } });
export const deleteNotification = (id: string) => call(E.notifications.delete, { params: { id } });

// --- workflows ---------------------------------------------------------------------
export interface WorkflowMethod {
  name: string;
  title: string;
  description?: string;
  schema?: Array<{ key: string; label: string; type: 'text' | 'number' | 'boolean' | 'album' | 'tag' | 'select'; options?: string[] }>;
}
export const getWorkflows = () => call<Workflow[]>(E.workflows.list);
export const getWorkflow = (id: string) => call<Workflow>(E.workflows.get, { params: { id } });
export const getWorkflowTriggers = () => call<Array<{ name: string; title: string }>>(E.workflows.triggers);
export const getPluginMethods = () => call<WorkflowMethod[]>(E.workflows.methods);
export const getWorkflowTemplates = () => call<Array<{ name: string; description?: string; workflow: Partial<Workflow> }>>(E.workflows.templates);
export const createWorkflow = (body: Partial<Workflow>) => call<Workflow>(E.workflows.create, { body });
export const updateWorkflow = (id: string, body: Partial<Workflow>) => call<Workflow>(E.workflows.update, { params: { id }, body });
export const deleteWorkflow = (id: string) => call(E.workflows.delete, { params: { id } });
export const getWorkflowLogs = (id: string) =>
  call<Array<{ id: string; createdAt: string; level: string; message: string }>>(E.workflows.logs, { params: { id } });
