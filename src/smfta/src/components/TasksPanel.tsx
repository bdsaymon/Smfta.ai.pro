import React, { useCallback, useEffect, useState } from 'react';
import { AlarmClock, Play, Trash2 } from 'lucide-react';
import type { AppSettings } from '../types';
import { loadSettings } from '../utils/settings';
import {
  MAX_SCHEDULED_TASKS,
  SCHEDULED_TASKS_CHAT_TITLE,
  computeNextRunAt,
  createScheduledTask,
  executeScheduledTask,
  loadScheduledTasks,
  recordTaskRun,
  saveScheduledTasks,
  startScheduledTaskRunner,
  type ScheduledTask,
  type ScheduledTaskRepeat,
  type ScheduledTaskRunResponse,
} from '../utils/scheduledTasks';
import { SettingToggle, SettingsCard } from './SettingsControls';

export interface TasksPanelProps {
  settings: AppSettings;
  notify?: (msg: string) => void;
}

function formatNextRun(task: ScheduledTask): string {
  const next = computeNextRunAt(task);
  if (next === null) {
    return task.repeat === 'once' && task.lastRunAt ? 'Completed' : 'Paused';
  }
  const d = new Date(next);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? `Today, ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

function formatRunAt(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const TasksPanel: React.FC<TasksPanelProps> = ({ settings, notify }) => {
  const [tasks, setTasks] = useState<ScheduledTask[]>(() => loadScheduledTasks());
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [time, setTime] = useState('09:00');
  const [repeat, setRepeat] = useState<ScheduledTaskRepeat>('once');
  const [formError, setFormError] = useState<string | null>(null);
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [expandedResultId, setExpandedResultId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setTasks(loadScheduledTasks());
  }, []);

  // Start the due-check runner once (singleton inside scheduledTasks.ts).
  // It only lives while this tab is open — see the limit notice below.
  useEffect(() => {
    startScheduledTaskRunner({
      getSettings: () => loadSettings(),
      notify,
      onTaskCompleted: () => refresh(),
    });
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreate = () => {
    setFormError(null);
    let task: ScheduledTask;
    try {
      task = createScheduledTask({ prompt, model, time, repeat });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not create task.');
      return;
    }
    const next = [...loadScheduledTasks(), task];
    if (next.length > MAX_SCHEDULED_TASKS) {
      setFormError(`Maximum ${MAX_SCHEDULED_TASKS} scheduled tasks. Delete one first.`);
      return;
    }
    saveScheduledTasks(next);
    setTasks(next);
    setPrompt('');
    setModel('');
    notify?.(`Scheduled task created — runs ${repeat === 'daily' ? 'daily' : 'once'} at ${time}.`);
  };

  const handleDelete = (id: string) => {
    const next = loadScheduledTasks().filter((t) => t.id !== id);
    saveScheduledTasks(next);
    setTasks(next);
  };

  const handleToggleEnabled = (id: string, enabled: boolean) => {
    const next = loadScheduledTasks().map((t) =>
      t.id === id ? { ...t, enabled } : t
    );
    saveScheduledTasks(next);
    setTasks(next);
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (runningIds[task.id]) return;
    setRunningIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      const result: ScheduledTaskRunResponse = await executeScheduledTask(
        task,
        loadSettings()
      );
      const record = {
        ranAt: Date.now(),
        ok: result.ok,
        text: result.text,
        ...(result.providerUsed ? { providerUsed: result.providerUsed } : {}),
        ...(result.modelUsed ? { modelUsed: result.modelUsed } : {}),
        ...(typeof result.latencyMs === 'number' ? { latencyMs: result.latencyMs } : {}),
      };
      saveScheduledTasks(recordTaskRun(loadScheduledTasks(), task.id, record));
      refresh();
      if (result.ok) {
        notify?.(`⏰ Task ran: “${task.prompt.slice(0, 60)}”`);
      } else {
        notify?.(`⏰ Task failed: ${result.text.slice(0, 120)}`);
      }
    } finally {
      setRunningIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  return (
    <div className="space-y-3" data-testid="settings-section-tasks">
      {/* Honest limits — never imply background execution or push alerts. */}
      <div
        data-testid="tasks-limit-notice"
        className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300 text-xs leading-relaxed"
      >
        <div className="font-semibold">How scheduled tasks actually work</div>
        <p className="opacity-90">
          Tasks run only while this app is open in a tab — the checker starts
          when you open this panel and checks once a minute. There is no push
          notification. The optional daily server wake-up (Vercel cron) cannot
          run a task by itself, because tasks are stored in this browser.
          Results are saved here and also copied to the “{SCHEDULED_TASKS_CHAT_TITLE}”
          chat when possible.
        </p>
      </div>

      <SettingsCard title="New scheduled task">
        <div className="space-y-2.5 pt-1">
          <textarea
            data-testid="tasks-prompt-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="What should the AI do at the scheduled time? e.g. Summarise today’s news in Bangla"
            rows={3}
            className="cs-input w-full text-[13px] py-2 resize-y"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              data-testid="tasks-model-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={`Model (blank = ${settings.externalModel || 'active model'})`}
              className="cs-input w-full text-xs py-1.5"
            />
            <input
              type="time"
              data-testid="tasks-time-input"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              aria-label="Time (24-hour)"
              className="cs-input w-full text-xs py-1.5"
            />
            <select
              data-testid="tasks-repeat-select"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value as ScheduledTaskRepeat)}
              aria-label="Repeat"
              className="cs-input w-full text-xs py-1.5"
            >
              <option value="once">Once</option>
              <option value="daily">Daily</option>
            </select>
          </div>
          {formError && (
            <div className="text-xs text-rose-500 dark:text-rose-300">{formError}</div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-[var(--ink-dim)]">
              {tasks.length}/{MAX_SCHEDULED_TASKS} tasks
            </span>
            <button
              type="button"
              data-testid="tasks-create-btn"
              onClick={handleCreate}
              disabled={!prompt.trim()}
              className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <AlarmClock className="w-3.5 h-3.5" />
              Schedule task
            </button>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard title={`Scheduled tasks (${tasks.length})`}>
        <div className="space-y-2 pt-1">
          {tasks.length === 0 && (
            <p className="text-xs text-[var(--ink-dim)] py-1">
              No scheduled tasks yet. Create one above — it will run when this
              app is open at the scheduled time.
            </p>
          )}
          {tasks.map((task) => {
            const isRunning = Boolean(runningIds[task.id]);
            const last = task.history[task.history.length - 1];
            return (
              <div
                key={task.id}
                data-testid={`scheduled-task-${task.id}`}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[var(--ink)] break-words">
                      {task.prompt}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-dim)] mt-0.5">
                      {task.repeat === 'daily' ? 'Daily' : 'Once'} · {task.time}
                      {task.model ? ` · ${task.model}` : ''} · Next: {formatNextRun(task)}
                    </div>
                    {task.lastRunAt && (
                      <div className="text-[11.5px] mt-0.5">
                        <span className={task.lastError ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'}>
                          {task.lastError
                            ? `Last run ${formatRunAt(task.lastRunAt)} — failed`
                            : `Last run ${formatRunAt(task.lastRunAt)} — ok${task.lastModelUsed ? ` · ${task.lastModelUsed}` : ''}${typeof task.lastLatencyMs === 'number' ? ` · ${Math.round(task.lastLatencyMs / 1000)}s` : ''}`}
                        </span>
                        {(task.lastResult || task.lastError) && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedResultId((prev) =>
                                prev === task.id ? null : task.id
                              )
                            }
                            className="ml-2 underline underline-offset-2 cursor-pointer"
                          >
                            {expandedResultId === task.id ? 'Hide result' : 'Show result'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      data-testid={`tasks-run-now-${task.id}`}
                      onClick={() => void handleRunNow(task)}
                      disabled={isRunning}
                      title="Run now"
                      className="px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs font-semibold text-[var(--text-2)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Play className="w-3 h-3" />
                      {isRunning ? 'Running…' : 'Run now'}
                    </button>
                    <button
                      type="button"
                      data-testid={`tasks-delete-${task.id}`}
                      onClick={() => handleDelete(task.id)}
                      aria-label="Delete task"
                      title="Delete task"
                      className="p-1.5 rounded text-[var(--text-3)] hover:text-[var(--settings-danger)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <SettingToggle
                  label="Enabled"
                  description={
                    task.repeat === 'once' && task.lastRunAt
                      ? 'One-time task — completed, will not run again'
                      : 'Task runs at the scheduled time while the app is open'
                  }
                  checked={task.enabled}
                  testId={`tasks-enabled-${task.id}`}
                  onChange={(v) => handleToggleEnabled(task.id, v)}
                />

                {expandedResultId === task.id && (task.lastResult || task.lastError) && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-xs text-[var(--ink)] whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                    {task.lastError
                      ? `⚠️ ${task.lastError}`
                      : task.lastResult}
                  </div>
                )}
                {expandedResultId === task.id && last && task.history.length > 1 && (
                  <details className="text-[11.5px] text-[var(--ink-dim)]">
                    <summary className="cursor-pointer">
                      Run history ({task.history.length})
                    </summary>
                    <ul className="mt-1 space-y-1">
                      {[...task.history].reverse().map((h, i) => (
                        <li key={`${h.ranAt}-${i}`}>
                          {formatRunAt(h.ranAt)} — {h.ok ? 'ok' : 'failed'}
                          {h.modelUsed ? ` · ${h.modelUsed}` : ''}
                          {typeof h.latencyMs === 'number' ? ` · ${Math.round(h.latencyMs / 1000)}s` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      </SettingsCard>
    </div>
  );
};
