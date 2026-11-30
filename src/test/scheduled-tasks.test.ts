import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHATS_STORAGE_KEY,
  SCHEDULED_TASKS_STORAGE_KEY,
  appendTaskResultToChats,
  computeNextRunAt,
  createScheduledTask,
  executeScheduledTask,
  getDueTasks,
  loadScheduledTasks,
  mostRecentOccurrenceOfTime,
  nextOccurrenceOfTime,
  recordTaskRun,
  sanitizeScheduledTasks,
  saveScheduledTasks,
  startScheduledTaskRunner,
  stopScheduledTaskRunner,
  type ScheduledTask,
} from '../smfta/src/utils/scheduledTasks';
import { DEFAULT_SETTINGS } from '../smfta/src/utils/settings';

function taskAt(
  time: string,
  overrides: Partial<ScheduledTask> = {}
): ScheduledTask {
  return {
    id: `task-test-${Math.random().toString(36).slice(2)}`,
    prompt: 'Summarise the news',
    model: '',
    time,
    repeat: 'daily',
    enabled: true,
    createdAt: Date.now(),
    history: [],
    ...overrides,
  };
}

/** "HH:MM" for `now` shifted by `minutesOffset`. */
function timeShifted(now: number, minutesOffset: number): string {
  const d = new Date(now + minutesOffset * 60_000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

describe('scheduled tasks — creation & validation', () => {
  it('creates a valid task with trimmed prompt and defaults', () => {
    const t = createScheduledTask({
      prompt: '  Hello world  ',
      time: '09:30',
      repeat: 'daily',
    });
    expect(t.prompt).toBe('Hello world');
    expect(t.time).toBe('09:30');
    expect(t.repeat).toBe('daily');
    expect(t.enabled).toBe(true);
    expect(t.history).toEqual([]);
  });

  it('rejects an empty prompt and a bad time', () => {
    expect(() =>
      createScheduledTask({ prompt: '   ', time: '09:30', repeat: 'once' })
    ).toThrow('Prompt is required.');
    expect(() =>
      createScheduledTask({ prompt: 'Hi', time: '9:30', repeat: 'once' })
    ).toThrow('Time must be HH:MM');
    expect(() =>
      createScheduledTask({ prompt: 'Hi', time: '25:00', repeat: 'once' })
    ).toThrow('Time must be HH:MM');
  });
});

describe('scheduled tasks — occurrence math', () => {
  it('next occurrence is today when the time is still ahead', () => {
    const now = new Date('2026-11-30T08:00:00').getTime();
    const next = nextOccurrenceOfTime('09:30', now);
    expect(next).toBe(new Date('2026-11-30T09:30:00').getTime());
  });

  it('next occurrence is tomorrow when the time already passed', () => {
    const now = new Date('2026-11-30T10:00:00').getTime();
    const next = nextOccurrenceOfTime('09:30', now);
    expect(next).toBe(new Date('2026-12-01T09:30:00').getTime());
  });

  it('most recent occurrence is today when the time already passed', () => {
    const now = new Date('2026-11-30T10:00:00').getTime();
    expect(mostRecentOccurrenceOfTime('09:30', now)).toBe(
      new Date('2026-11-30T09:30:00').getTime()
    );
  });

  it('most recent occurrence is yesterday when the time is still ahead', () => {
    const now = new Date('2026-11-30T08:00:00').getTime();
    expect(mostRecentOccurrenceOfTime('09:30', now)).toBe(
      new Date('2026-11-29T09:30:00').getTime()
    );
  });

  it('returns null for an invalid time', () => {
    expect(nextOccurrenceOfTime('99:99', Date.now())).toBeNull();
    expect(mostRecentOccurrenceOfTime('x', Date.now())).toBeNull();
  });
});

describe('scheduled tasks — due checks', () => {
  it('a daily task is due when its time passed today and it has not run', () => {
    const now = Date.now();
    const due = getDueTasks([taskAt(timeShifted(now, -60))], now);
    expect(due).toHaveLength(1);
  });

  it('a daily task is not due twice for the same occurrence', () => {
    const now = Date.now();
    const time = timeShifted(now, -60);
    const occ = mostRecentOccurrenceOfTime(time, now)!;
    const due = getDueTasks([taskAt(time, { lastRunAt: occ + 1000 })], now);
    expect(due).toHaveLength(0);
  });

  it('a daily task is due again for a newer occurrence', () => {
    const now = Date.now();
    const time = timeShifted(now, -60);
    const occ = mostRecentOccurrenceOfTime(time, now)!;
    // Last ran before today's occurrence (e.g. yesterday).
    const due = getDueTasks([taskAt(time, { lastRunAt: occ - 24 * 3600_000 })], now);
    expect(due).toHaveLength(1);
  });

  it('a once task is due only until its first run', () => {
    const now = Date.now();
    const time = timeShifted(now, -60);
    expect(
      getDueTasks([taskAt(time, { repeat: 'once' })], now)
    ).toHaveLength(1);
    expect(
      getDueTasks([taskAt(time, { repeat: 'once', lastRunAt: now - 1000 })], now)
    ).toHaveLength(0);
  });

  it('disabled tasks and future times are never due', () => {
    const now = Date.now();
    expect(
      getDueTasks(
        [
          taskAt(timeShifted(now, -60), { enabled: false }),
          taskAt(timeShifted(now, 60)),
        ],
        now
      )
    ).toHaveLength(0);
  });

  it('computeNextRunAt is null for disabled / completed-once tasks', () => {
    const now = Date.now();
    expect(
      computeNextRunAt(taskAt('09:00', { enabled: false }), now)
    ).toBeNull();
    expect(
      computeNextRunAt(
        taskAt('09:00', { repeat: 'once', lastRunAt: now - 1000 }),
        now
      )
    ).toBeNull();
    expect(
      computeNextRunAt(taskAt(timeShifted(now, 30)), now)
    ).toBeGreaterThan(now);
  });
});

describe('scheduled tasks — sanitize & record', () => {
  it('drops malformed entries and caps prompt/history', () => {
    const cleaned = sanitizeScheduledTasks([
      taskAt('09:00'),
      { id: 'bad', prompt: '', time: '09:00' },
      { id: 'bad2', prompt: 'x', time: 'not-a-time' },
      taskAt('10:00', {
        prompt: 'y'.repeat(5000),
        history: Array.from({ length: 30 }, (_, i) => ({
          ranAt: i + 1,
          ok: true,
          text: 'ok',
        })),
      }),
    ]);
    expect(cleaned).toHaveLength(2);
    expect(cleaned[1].prompt).toHaveLength(4000);
    expect(cleaned[1].history).toHaveLength(20);
  });

  it('recording a run disables a once task but keeps a daily task enabled', () => {
    const once = taskAt('09:00', { repeat: 'once' });
    const daily = taskAt('09:00', { repeat: 'daily' });
    const rec = { ranAt: Date.now(), ok: true, text: 'done' };
    const afterOnce = recordTaskRun([once], once.id, rec);
    const afterDaily = recordTaskRun([daily], daily.id, rec);
    expect(afterOnce[0].enabled).toBe(false);
    expect(afterOnce[0].lastResult).toBe('done');
    expect(afterDaily[0].enabled).toBe(true);
    expect(afterDaily[0].history).toHaveLength(1);
  });
});

describe('scheduled tasks — storage round-trip', () => {
  beforeEach(() => {
    localStorage.removeItem(SCHEDULED_TASKS_STORAGE_KEY);
    localStorage.removeItem(CHATS_STORAGE_KEY);
  });
  afterEach(() => {
    localStorage.removeItem(SCHEDULED_TASKS_STORAGE_KEY);
    localStorage.removeItem(CHATS_STORAGE_KEY);
  });

  it('saves and loads tasks', () => {
    saveScheduledTasks([taskAt('09:00'), taskAt('10:00', { repeat: 'once' })]);
    const loaded = loadScheduledTasks();
    expect(loaded).toHaveLength(2);
    expect(loaded[0].time).toBe('09:00');
  });

  it('returns [] for corrupt storage instead of throwing', () => {
    localStorage.setItem(SCHEDULED_TASKS_STORAGE_KEY, '{not json');
    expect(loadScheduledTasks()).toEqual([]);
  });

  it('appends a run result to the Scheduled Tasks chat session', () => {
    const task = taskAt('09:00');
    expect(
      appendTaskResultToChats(task, { ok: true, text: 'The news: ...' })
    ).toBe(true);
    const sessions = JSON.parse(
      localStorage.getItem(CHATS_STORAGE_KEY) || '[]'
    ) as Array<{ title: string; msgs: Array<{ role: string; text: string }> }>;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].title).toBe('⏰ Scheduled Tasks');
    expect(sessions[0].msgs).toHaveLength(2);
    expect(sessions[0].msgs[0].role).toBe('user');
    expect(sessions[0].msgs[1].text).toContain('The news');
    // A second run appends to the same session, not a new one.
    appendTaskResultToChats(task, { ok: false, text: 'boom' });
    const again = JSON.parse(
      localStorage.getItem(CHATS_STORAGE_KEY) || '[]'
    ) as Array<{ msgs: unknown[] }>;
    expect(again).toHaveLength(1);
    expect(again[0].msgs).toHaveLength(4);
  });
});

describe('scheduled tasks — execution via stubbed fetch', () => {
  const settings = { ...DEFAULT_SETTINGS };

  it('maps a successful server reply', async () => {
    const fetchMock = vi.fn(
      async (
        _url: string,
        _init?: { body?: unknown }
      ): Promise<Response> =>
        new Response(
          JSON.stringify({
            ok: true,
            text: 'reply text',
            providerUsed: 'groq',
            modelUsed: 'openai/gpt-oss-120b',
            latencyMs: 1234,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const res = await executeScheduledTask(taskAt('09:00'), settings, { fetchImpl });
    expect(res.ok).toBe(true);
    expect(res.text).toBe('reply text');
    expect(res.modelUsed).toBe('openai/gpt-oss-120b');
    expect(fetchMock).toHaveBeenCalledOnce();
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const sent = JSON.parse(String(firstCall?.[1]?.body ?? ''));
    expect(sent.prompt).toBe('Summarise the news');
  });

  it('reports a server-side failure honestly instead of a fake success', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: false, message: 'Scheduled task failed (AUTH_INVALID)' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;
    const res = await executeScheduledTask(taskAt('09:00'), settings, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.text).toContain('AUTH_INVALID');
  });

  it('reports an unreachable server honestly', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch failed');
    }) as unknown as typeof fetch;
    const res = await executeScheduledTask(taskAt('09:00'), settings, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.text).toContain('Could not reach the server');
  });
});

describe('scheduled tasks — runner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(SCHEDULED_TASKS_STORAGE_KEY);
    localStorage.removeItem(CHATS_STORAGE_KEY);
  });
  afterEach(() => {
    stopScheduledTaskRunner();
    vi.useRealTimers();
    localStorage.removeItem(SCHEDULED_TASKS_STORAGE_KEY);
    localStorage.removeItem(CHATS_STORAGE_KEY);
  });

  it('runs a due task on start and records the result', async () => {
    const now = Date.now();
    saveScheduledTasks([taskAt(timeShifted(now, -60))]);
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, text: 'ran ok', latencyMs: 500 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const notify = vi.fn();
    startScheduledTaskRunner({
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      notify,
      fetchImpl,
      checkIntervalMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const stored = loadScheduledTasks();
    expect(stored[0].lastResult).toBe('ran ok');
    expect(stored[0].history).toHaveLength(1);
    expect(notify).toHaveBeenCalled();
  });

  it('starting twice does not double-schedule the interval', async () => {
    const now = Date.now();
    saveScheduledTasks([taskAt(timeShifted(now, -60))]);
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, text: 'ran ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const deps = {
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      fetchImpl,
      checkIntervalMs: 1000,
    };
    startScheduledTaskRunner(deps);
    startScheduledTaskRunner(deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
