const assert = require('node:assert/strict');
const test = require('node:test');

const {
    runExclusiveAutomationTask,
    getAutomationLockSnapshot,
} = require('../dist/services/automation-lock');

test('automation lock serializes top-level tasks', async () => {
    let active = 0;
    let maxActive = 0;

    const task = async (delay) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, delay));
        active -= 1;
    };

    await Promise.all([
        runExclusiveAutomationTask('task-a', () => task(15)),
        runExclusiveAutomationTask('task-b', () => task(5)),
        runExclusiveAutomationTask('task-c', () => task(10)),
    ]);

    assert.equal(maxActive, 1);
});

test('automation lock allows nested calls in the same task', async () => {
    let active = 0;
    let maxActive = 0;

    await runExclusiveAutomationTask('outer', async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await runExclusiveAutomationTask('inner', async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 5));
            active -= 1;
        });
        active -= 1;
    });

    assert.equal(maxActive, 2);
});

test('a stuck task is released by the hard timeout so queued tasks can run', async () => {
    const order = [];
    const stuck = runExclusiveAutomationTask('stuck-task', () => new Promise(() => {}), { timeoutMs: 40 });
    const next = runExclusiveAutomationTask('next-task', async () => {
        order.push('next-start');
        await new Promise(resolve => setTimeout(resolve, 5));
        order.push('next-end');
        return 'ok';
    }, { timeoutMs: 1000 });

    await assert.rejects(stuck, (error) => error?.code === 'AUTOMATION_TASK_TIMEOUT');
    assert.equal(await next, 'ok');
    assert.deepEqual(order, ['next-start', 'next-end']);

    const snapshot = getAutomationLockSnapshot();
    assert.equal(snapshot.running, false);
    assert.equal(snapshot.queued, 0);
    assert.equal(snapshot.lastTimeout?.name, 'stuck-task');
});

test('queued tasks before a stuck holder are counted and drained', async () => {
    const stuck = runExclusiveAutomationTask('blocker', () => new Promise(() => {}), { timeoutMs: 40 });
    const waiter = runExclusiveAutomationTask('waiter', async () => 'done', { timeoutMs: 1000 });

    await new Promise(resolve => setTimeout(resolve, 5));
    const queuedSnapshot = getAutomationLockSnapshot();
    assert.equal(queuedSnapshot.running, true);
    assert.equal(queuedSnapshot.currentTask?.name, 'blocker');
    assert.equal(queuedSnapshot.queued, 1);

    await assert.rejects(stuck, (error) => error?.code === 'AUTOMATION_TASK_TIMEOUT');
    assert.equal(await waiter, 'done');
    assert.equal(getAutomationLockSnapshot().queued, 0);
});

test('a queued task stops waiting after its own wait timeout instead of running late', async () => {
    let waiterExecuted = false;
    const stuck = runExclusiveAutomationTask('holder', () => new Promise(() => {}), { timeoutMs: 120 });
    const waiter = runExclusiveAutomationTask('late-waiter', async () => {
        waiterExecuted = true;
        return 'late';
    }, { waitTimeoutMs: 30, timeoutMs: 1000 });

    await assert.rejects(waiter, (error) => error?.code === 'AUTOMATION_LOCK_WAIT_TIMEOUT');
    await assert.rejects(stuck, (error) => error?.code === 'AUTOMATION_TASK_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(waiterExecuted, false);
    assert.equal(getAutomationLockSnapshot().queued, 0);
});
