/**
 * Scheduled tasks (reminders that run a prompt on a schedule).
 *
 * STORAGE — tasks live in the browser (localStorage `smfta_scheduled_tasks_v1`),
 * the same user-data path settings (`smfta_settings`) and chats
 * (`smfta_chats_v2`) already use. No new backend was invented: the server
 * engine is stateless per instance (see repo AGENTS.md) and cannot own
 * task definitions, so there is nothing for a deployed cron to read.
 *
 * HONEST LIMITS (also shown in the Tasks panel UI):
 * - A task runs only while this app is open in a tab. The runner is a
 *   client-side interval started when the Tasks panel is first opened.
 * - There is no push notification. The optional Vercel cron in vercel.json
 *   only wakes `POST /api/tasks/run`; on its own it cannot execute a task,
 *   because the task definitions live in this browser.
 * - A completed run is stored on the task itself (last result + run
 *   history) and best-effort appended to a "Scheduled Tasks" chat session.
 *   The chat append is best-effort: the open app holds chats in memory and
 *   saves them on change, so it can overwrite a runner append made while
 *   the tab was open. The panel copy is the durable one.
 */
import type { AppSettings, ChatMessage, ChatSession } from '../types';
import { createUniqueId } from './helpers';

export const SCHEDULED_TASKS_STORAGE_KEY = 'smfta_scheduled_tasks_v1';
export const SCHEDULED_TASKS_CHAT_TITLE = '⏰ Scheduled Tasks';
/** How often the runner checks for due tasks (ms). */
export const SCHEDULED_TASK_CHECK_INTERVAL_MS = 60_000;
/** Server round-trip budget for one scheduled run (ms). */
export const SCHEDULED_TASK_RUN_TIMEOUT_MS = 90_000;
export const MAX_SCHEDULED_TASKS = 20;
export const MAX_TASK_RUN_HISTORY = 20;

export type ScheduledTaskRepeat = 'once' | 'daily';

export interface ScheduledTaskRunRecord {
  ranAt: number;
  ok: boolean;
  /** Provider/model that actually answered, when known. */
  providerUsed?: string;
  modelUsed?: string;
  latencyMs?: number;
  /** Full reply text (capped on save) or the error message. */
  text: string;
}

export interface ScheduledTask {
  id: string;
  prompt: string;
  /** Model override; empty = the active model from settings. */
  model: string;
  /** HH:MM, 24-hour local time. */
  time: string;
  repeat: ScheduledTaskRepeat;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastResult?: string;
  lastError?: string;
  lastProviderUsed?: string;
  lastModelUsed?: string;
  lastLatencyMs?: number;
  history: ScheduledTaskRunRecord[];
}

export interface ScheduledTaskInput {
  prompt: string;
  model?: string;
  time: string;
  repeat: ScheduledTaskRepeat;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidTaskTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value);
}

function newTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `task-${crypto.randomUUID()}`;
  }
  return `task-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export function createScheduledTask(input: ScheduledTaskInput): ScheduledTask {
  const prompt = String(input.prompt || '').trim().slice(0, 4000);
  if (!prompt) throw new Error('Prompt is required.');
  if (!isValidTaskTime(input.time)) {
    throw new Error('Time must be HH:MM (24-hour).');
  }
  return {
    id: newTaskId(),
    prompt,
    model: String(input.model || '').trim().slice(0, 200),
    time: input.time,
    repeat: input.repeat === 'daily' ? 'daily' : 'once',
    enabled: true,
    createdAt: Date.now(),
    history: [],
  };
}

/** Next local wall-clock occurrence of `time` at or after `now`. */
export function nextOccurrenceOfTime(time: string, now: number): number | null {
  if (!isValidTaskTime(time)) return null;
  const [hh, mm] = time.split(':').map(Number);
  const d = new Date(now);
  d.setHours(hh, mm, 0, 0);
  let at = d.getTime();
  if (at < now) {
    at += 24 * 60 * 60 * 1000;
  }
  return at;
}

/** Most recent local wall-clock occurrence of `time` at or before `now`. */
export function mostRecentOccurrenceOfTime(time: string, now: number): number | null {
  if (!isValidTaskTime(time)) return null;
  const [hh, mm] = time.split(':').map(Number);
  const d = new Date(now);
  d.setHours(hh, mm, 0, 0);
  let at = d.getTime();
  if (at > now) {
    at -= 24 * 60 * 60 * 1000;
  }
  return at;
}

/**
 * Next run timestamp for a task, or null when it will never run again
 * (disabled, or a `once` task that already ran).
 */
export function computeNextRunAt(task: ScheduledTask, now = Date.now()): number | null {
  if (!task.enabled) return null;
  if (task.repeat === 'once' && task.lastRunAt) return null;
  return nextOccurrenceOfTime(task.time, now);
}

export function getDueTasks(
  tasks: ScheduledTask[],
  now = Date.now()
): ScheduledTask[] {
  // Due = the most recent scheduled occurrence has passed and this task
  // has not run for that occurrence yet. (Using the *next* occurrence
  // here would never fire: it is always in the future.) If the app was
  // closed for days, a daily task runs once for the latest missed
  // occurrence — it does not backlog one run per missed day.
  // Guard: a task must not fire for an occurrence that predates it — a
  // task created at 10:00 for 11:00 must not immediately fire for
  // yesterday's 11:00 (that is what mostRecentOccurrenceOfTime returns
  // for a future time today). It MAY fire for today's occurrence, or for
  // a missed occurrence from when it already existed.
  return tasks.filter((t) => {
    if (!t.enabled) return false;
    const occ = mostRecentOccurrenceOfTime(t.time, now);
    if (occ === null || occ > now) return false;
    const occIsToday =
      new Date(occ).toDateString() === new Date(now).toDateString();
    const existedAtOccurrence =
      typeof t.createdAt === 'number' && t.createdAt <= occ;
    if (!occIsToday && !existedAtOccurrence) return false;
    if (t.repeat === 'once') return !t.lastRunAt;
    return !t.lastRunAt || t.lastRunAt < occ;
  });
}

function sanitizeRunRecord(raw: unknown): ScheduledTaskRunRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ranAt !== 'number' || !Number.isFinite(r.ranAt)) return null;
  if (typeof r.text !== 'string') return null;
  return {
    ranAt: r.ranAt,
    ok: r.ok === true,
    ...(typeof r.providerUsed === 'string' ? { providerUsed: r.providerUsed.slice(0, 120) } : {}),
    ...(typeof r.modelUsed === 'string' ? { modelUsed: r.modelUsed.slice(0, 200) } : {}),
    ...(typeof r.latencyMs === 'number' && Number.isFinite(r.latencyMs)
      ? { latencyMs: Math.round(r.latencyMs) }
      : {}),
    text: r.text.slice(0, 8000),
  };
}

export function sanitizeScheduledTasks(input: unknown): ScheduledTask[] {
  if (!Array.isArray(input)) return [];
  const out: ScheduledTask[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const id =
      typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 120) : '';
    const prompt =
      typeof o.prompt === 'string' ? o.prompt.trim().slice(0, 4000) : '';
    if (!id || !prompt || seen.has(id) || !isValidTaskTime(o.time)) continue;
    seen.add(id);
    const history = Array.isArray(o.history)
      ? o.history
          .map(sanitizeRunRecord)
          .filter((r): r is ScheduledTaskRunRecord => r !== null)
          .slice(-MAX_TASK_RUN_HISTORY)
      : [];
    out.push({
      id,
      prompt,
      model: typeof o.model === 'string' ? o.model.trim().slice(0, 200) : '',
      time: o.time as string,
      repeat: o.repeat === 'daily' ? 'daily' : 'once',
      enabled: o.enabled !== false,
      createdAt:
        typeof o.createdAt === 'number' && Number.isFinite(o.createdAt)
          ? o.createdAt
          : Date.now(),
      ...(typeof o.lastRunAt === 'number' && Number.isFinite(o.lastRunAt)
        ? { lastRunAt: o.lastRunAt }
        : {}),
      ...(typeof o.lastResult === 'string' ? { lastResult: o.lastResult.slice(0, 8000) } : {}),
      ...(typeof o.lastError === 'string' ? { lastError: o.lastError.slice(0, 500) } : {}),
      ...(typeof o.lastProviderUsed === 'string'
        ? { lastProviderUsed: o.lastProviderUsed.slice(0, 120) }
        : {}),
      ...(typeof o.lastModelUsed === 'string'
        ? { lastModelUsed: o.lastModelUsed.slice(0, 200) }
        : {}),
      ...(typeof o.lastLatencyMs === 'number' && Number.isFinite(o.lastLatencyMs)
        ? { lastLatencyMs: Math.round(o.lastLatencyMs) }
        : {}),
      history,
    });
    if (out.length >= MAX_SCHEDULED_TASKS) break;
  }
  return out;
}

export function loadScheduledTasks(): ScheduledTask[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SCHEDULED_TASKS_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeScheduledTasks(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveScheduledTasks(tasks: ScheduledTask[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      SCHEDULED_TASKS_STORAGE_KEY,
      JSON.stringify(sanitizeScheduledTasks(tasks))
    );
  } catch {
    // Storage full/blocked: the in-memory copy still works for this session.
  }
}

/** Record a completed run on the task (durable copy shown in the panel). */
export function recordTaskRun(
  tasks: ScheduledTask[],
  taskId: string,
  record: ScheduledTaskRunRecord
): ScheduledTask[] {
  return tasks.map((t) => {
    if (t.id !== taskId) return t;
    const history = [...t.history, record].slice(-MAX_TASK_RUN_HISTORY);
    return {
      ...t,
      lastRunAt: record.ranAt,
      ...(record.ok
        ? {
            lastResult: record.text,
            lastError: undefined,
            lastProviderUsed: record.providerUsed,
            lastModelUsed: record.modelUsed,
            lastLatencyMs: record.latencyMs,
          }
        : { lastError: record.text }),
      // A `once` task is done after its first run; it must not re-fire.
      enabled: t.repeat === 'once' ? false : t.enabled,
      history,
    };
  });
}

// ---------------------------------------------------------------------------
// Execution (shared by the runner and the panel's Run-now button)
// ---------------------------------------------------------------------------

export interface ScheduledTaskRunResponse {
  ok: boolean;
  text: string;
  providerUsed?: string;
  modelUsed?: string;
  latencyMs?: number;
  message?: string;
}

export interface ExecuteScheduledTaskOptions {
  /** Override fetch (tests). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Runs one task's prompt through the server (`POST /api/tasks/run`, the
 * existing non-streaming engine call). Returns the raw result — never a
 * fake success: a failed run reports ok:false with the real error.
 */
export async function executeScheduledTask(
  task: ScheduledTask,
  settings: AppSettings,
  opts: ExecuteScheduledTaskOptions = {}
): Promise<ScheduledTaskRunResponse> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? SCHEDULED_TASK_RUN_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl('/api/tasks/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: task.id,
        prompt: task.prompt,
        model: task.model || undefined,
        provider: settings.provider,
        externalKeys: settings.externalKeys,
        externalModel: task.model || settings.externalModel,
        externalBaseUrl: settings.externalBaseUrl,
        customHeaders: settings.customHeaders,
        customParams: settings.customParams,
      }),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    if (!resp.ok || !data || typeof data !== 'object') {
      return {
        ok: false,
        text: `Server returned HTTP ${resp.status}; the task did not run.`,
      };
    }
    return {
      ok: data.ok === true,
      text: String(
        (data.ok === true ? data.text : data.message || data.error) ?? ''
      ).slice(0, 8000),
      ...(typeof data.providerUsed === 'string'
        ? { providerUsed: data.providerUsed }
        : {}),
      ...(typeof data.modelUsed === 'string' ? { modelUsed: data.modelUsed } : {}),
      ...(typeof data.latencyMs === 'number'
        ? { latencyMs: Math.round(data.latencyMs) }
        : {}),
    };
  } catch (err) {
    const aborted =
      err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
    return {
      ok: false,
      text: aborted
        ? `Timed out after ${Math.round(timeoutMs / 1000)}s — the server did not answer in time.`
        : `Could not reach the server (${err instanceof Error ? err.message : 'network error'}). The task did not run.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Best-effort chat append (see the header comment on why it is best-effort)
// ---------------------------------------------------------------------------

export const CHATS_STORAGE_KEY = 'smfta_chats_v2';

export function appendTaskResultToChats(
  task: ScheduledTask,
  result: ScheduledTaskRunResponse
): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(CHATS_STORAGE_KEY);
    const sessions: ChatSession[] = raw ? (JSON.parse(raw) as ChatSession[]) : [];
    if (!Array.isArray(sessions)) return false;
    const now = Date.now();
    const userMsg: ChatMessage = {
      id: createUniqueId('u'),
      role: 'user',
      text: `⏰ Scheduled task (${task.repeat}, ${task.time}):\n${task.prompt}`,
      ts: now,
    };
    const aiMsg: ChatMessage = {
      id: createUniqueId('ai'),
      role: 'ai',
      text: result.ok
        ? result.text
        : `⚠️ Scheduled task failed: ${result.text}`,
      ts: now,
      ...(result.providerUsed ? { providerUsed: result.providerUsed } : {}),
      ...(result.modelUsed ? { modelUsed: result.modelUsed } : {}),
      ...(result.ok ? {} : { isError: true }),
    };
    const existing = sessions.find((s) => s.title === SCHEDULED_TASKS_CHAT_TITLE);
    if (existing) {
      existing.msgs = [...(existing.msgs || []), userMsg, aiMsg];
    } else {
      sessions.unshift({
        id: now,
        title: SCHEDULED_TASKS_CHAT_TITLE,
        titleSource: 'user',
        msgs: [userMsg, aiMsg],
      } as ChatSession);
    }
    localStorage.setItem(CHATS_STORAGE_KEY, JSON.stringify(sessions));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Runner — interval due-check while the app is open
// ---------------------------------------------------------------------------

export interface ScheduledTaskRunnerDeps {
  getSettings: () => AppSettings;
  notify?: (msg: string) => void;
  /** Called after every completed run (success or failure). */
  onTaskCompleted?: (task: ScheduledTask, result: ScheduledTaskRunResponse) => void;
  checkIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

let runnerTimer: ReturnType<typeof setInterval> | null = null;
let runnerRunningIds = new Set<string>();

export function isScheduledTaskRunnerActive(): boolean {
  return runnerTimer !== null;
}

/** For tests: stop the runner and clear in-flight marks. */
export function stopScheduledTaskRunner(): void {
  if (runnerTimer !== null) {
    clearInterval(runnerTimer);
    runnerTimer = null;
  }
  runnerRunningIds = new Set<string>();
}

async function runDueTasksOnce(deps: ScheduledTaskRunnerDeps): Promise<void> {
  const now = Date.now();
  const tasks = loadScheduledTasks();
  const due = getDueTasks(tasks, now).filter((t) => !runnerRunningIds.has(t.id));
  for (const task of due) {
    runnerRunningIds.add(task.id);
    try {
      const settings = deps.getSettings();
      const startedAt = Date.now();
      const result = await executeScheduledTask(task, settings, {
        fetchImpl: deps.fetchImpl,
      });
      const record: ScheduledTaskRunRecord = {
        ranAt: startedAt,
        ok: result.ok,
        text: result.text,
        ...(result.providerUsed ? { providerUsed: result.providerUsed } : {}),
        ...(result.modelUsed ? { modelUsed: result.modelUsed } : {}),
        ...(typeof result.latencyMs === 'number'
          ? { latencyMs: result.latencyMs }
          : {}),
      };
      saveScheduledTasks(recordTaskRun(loadScheduledTasks(), task.id, record));
      appendTaskResultToChats(task, result);
      deps.onTaskCompleted?.(task, result);
      deps.notify?.(
        result.ok
          ? `⏰ Scheduled task ran: “${task.prompt.slice(0, 60)}”`
          : `⏰ Scheduled task failed: ${result.text.slice(0, 120)}`
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unknown error while running task.';
      const record: ScheduledTaskRunRecord = {
        ranAt: Date.now(),
        ok: false,
        text: message.slice(0, 500),
      };
      saveScheduledTasks(recordTaskRun(loadScheduledTasks(), task.id, record));
      deps.onTaskCompleted?.(task, { ok: false, text: message });
      deps.notify?.(`⏰ Scheduled task failed: ${message.slice(0, 120)}`);
    } finally {
      runnerRunningIds.delete(task.id);
    }
  }
}

/**
 * Starts the due-check interval (singleton — calling twice is a no-op).
 * The runner only lives while this tab is open; that is the honest limit
 * of browser-stored tasks. Call from the Tasks panel on mount.
 */
export function startScheduledTaskRunner(deps: ScheduledTaskRunnerDeps): void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
  if (runnerTimer !== null) return;
  void runDueTasksOnce(deps);
  runnerTimer = setInterval(
    () => {
      void runDueTasksOnce(deps);
    },
    deps.checkIntervalMs ?? SCHEDULED_TASK_CHECK_INTERVAL_MS
  );
}
