export {};

const { AsyncLocalStorage } = require('node:async_hooks');
const { createModuleLogger } = require('./logger');

const lockLogger = createModuleLogger('automation-lock');

/**
 * 全局自动任务锁的兜底超时。
 *
 * 所有持锁任务最终都应该被底层请求超时、循环上限或协作式中止收敛；一旦某个任务
 * 因为逻辑缺陷永远不 settle，后面的农场/好友/牧场/面板请求都会在 tail 上无限排队。
 * 这里给持锁任务一个硬上限：超时后释放锁并让等待者继续，同时把任务标成超时日志，
 * 真正的僵尸任务仍会在后台自行结束（无法从 JS 侧强杀），但不会再堵死整条链路。
 */
const DEFAULT_TASK_TIMEOUT_MS = 15 * 60 * 1000;
/** 持锁时间超过这个值先告警一次，便于在硬超时之前发现问题。 */
const SOFT_WARN_MS = 5 * 60 * 1000;

interface AutomationLockStore {
    exclusive: true;
    active: boolean;
}

interface AutomationTaskOptions {
    detached?: boolean;
    /** 0 表示不设硬超时；不传走 DEFAULT_TASK_TIMEOUT_MS。 */
    timeoutMs?: number;
    /** 排队等待上限：超过后直接失败，不再无限排在锁后面（0/不传表示一直等）。 */
    waitTimeoutMs?: number;
}

interface RunningTaskInfo {
    id: number;
    name: string;
    startedAt: number;
}

interface TimeoutInfo {
    id: number;
    name: string;
    startedAt: number;
    timedOutAt: number;
    durationMs: number;
}

const storage: any = new AsyncLocalStorage();
let tail: Promise<void> = Promise.resolve();
let running = false;
let queued = 0;
let taskSequence = 0;
let currentTask: RunningTaskInfo | null = null;
let lastTimeout: TimeoutInfo | null = null;

function resolveTimeoutMs(value: any): number {
    if (value === 0) return 0;
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return Math.max(1, Math.floor(num));
    return DEFAULT_TASK_TIMEOUT_MS;
}

function runWithWatchdog<T>(
    taskName: string,
    taskStore: AutomationLockStore,
    taskFn: () => T | PromiseLike<T>,
    timeoutMs: number,
): Promise<T> {
    const id = ++taskSequence;
    const startedAt = Date.now();
    currentTask = { id, name: taskName, startedAt };

    const invoke: Promise<T> = Promise.resolve().then(() => storage.run(taskStore, taskFn));

    const softTimer = setTimeout(() => {
        if (!running || !currentTask || currentTask.id !== id) return;
        lockLogger.warn(`自动任务持锁时间过长: ${taskName}`, {
            module: 'automation',
            event: '自动任务锁',
            result: 'slow',
            task: taskName,
            durationMs: Date.now() - startedAt,
            queued,
        });
    }, timeoutMs ? Math.min(SOFT_WARN_MS, Math.max(1000, Math.floor(timeoutMs * 0.8))) : SOFT_WARN_MS);

    if (!timeoutMs) {
        return invoke.finally(() => clearTimeout(softTimer));
    }

    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const hardTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            clearTimeout(softTimer);
            const timedOutAt = Date.now();
            const durationMs = timedOutAt - startedAt;
            lastTimeout = { id, name: taskName, startedAt, timedOutAt, durationMs };
            // 释放后僵尸任务里再发起的嵌套锁请求必须重新排队，不能继续走 bypass。
            taskStore.active = false;
            lockLogger.error(`自动任务超时，释放全局锁: ${taskName}`, {
                module: 'automation',
                event: '自动任务锁',
                result: 'timeout',
                task: taskName,
                durationMs,
                queued,
            });
            reject(Object.assign(new Error(`自动任务超时: ${taskName}（${Math.round(durationMs / 1000)}s）`), {
                code: 'AUTOMATION_TASK_TIMEOUT',
                taskName,
                durationMs,
            }));
        }, timeoutMs);

        invoke.then(
            (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(softTimer);
                clearTimeout(hardTimer);
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(softTimer);
                clearTimeout(hardTimer);
                reject(error);
            },
        );
    });
}

function runExclusiveAutomationTask<T>(
    taskName: string,
    taskFn: () => T | PromiseLike<T>,
    options: AutomationTaskOptions = {},
): Promise<T> {
    const store: AutomationLockStore | undefined = storage.getStore();
    if (!options.detached && store && store.exclusive && store.active) return Promise.resolve(taskFn());

    queued += 1;
    let cancelled = false;
    const run = tail.then(async () => {
        queued = Math.max(0, queued - 1);
        if (cancelled) {
            throw Object.assign(new Error(`等待自动任务锁超时: ${taskName}`), {
                code: 'AUTOMATION_LOCK_WAIT_TIMEOUT',
                taskName,
            });
        }
        running = true;
        const taskStore: AutomationLockStore = { exclusive: true, active: true };
        try {
            return await runWithWatchdog(taskName, taskStore, taskFn, resolveTimeoutMs(options.timeoutMs));
        } finally {
            taskStore.active = false;
            running = false;
            currentTask = null;
        }
    });
    tail = run.then(() => undefined, () => undefined);

    const waitTimeoutMs = Math.max(0, Number(options.waitTimeoutMs) || 0);
    if (!waitTimeoutMs) return run;

    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const waitTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cancelled = true;
            lockLogger.error(`等待自动任务锁超时: ${taskName}`, {
                module: 'automation',
                event: '自动任务锁',
                result: 'wait_timeout',
                task: taskName,
                waitTimeoutMs,
                queued,
            });
            reject(Object.assign(new Error(`等待自动任务锁超时: ${taskName}`), {
                code: 'AUTOMATION_LOCK_WAIT_TIMEOUT',
                taskName,
                waitTimeoutMs,
            }));
        }, waitTimeoutMs);
        run.then(
            (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(waitTimer);
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(waitTimer);
                reject(error);
            },
        );
    });
}

function isAutomationTaskRunning(): boolean {
    return running;
}

/** 诊断用快照：谁持锁、持了多久、队列里还有多少任务、最近一次超时。 */
function getAutomationLockSnapshot(): {
    running: boolean;
    queued: number;
    currentTask: { id: number; name: string; startedAt: number; runningMs: number } | null;
    lastTimeout: TimeoutInfo | null;
} {
    return {
        running,
        queued,
        currentTask: currentTask
            ? { ...currentTask, runningMs: Math.max(0, Date.now() - currentTask.startedAt) }
            : null,
        lastTimeout: lastTimeout ? { ...lastTimeout } : null,
    };
}

module.exports = {
    DEFAULT_TASK_TIMEOUT_MS,
    SOFT_WARN_MS,
    runExclusiveAutomationTask,
    isAutomationTaskRunning,
    getAutomationLockSnapshot,
};
