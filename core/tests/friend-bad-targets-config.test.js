const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// 账号配置会落盘到数据目录；测试用独立临时目录，避免污染真实账号。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-bad-targets-'));
process.env.FARM_DATA_DIR = dataDir;

const store = require('../dist/models/store');

test.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('自动捣乱指定好友 GID 能保存并读回', () => {
    const accountId = 'friend-bad-targets-test';
    store.applyConfigSnapshot({
        friendBadTargets: [123456789, 987654321, 123456789, 0, -1],
    }, { accountId });

    assert.deepEqual(store.getConfigSnapshot(accountId).friendBadTargets, [123456789, 987654321]);
    assert.deepEqual(store.getFriendBadTargets(accountId), [123456789, 987654321]);

    // 保存其它策略字段时不能把指定好友覆盖回空数组。
    store.applyConfigSnapshot({ stealDelaySeconds: 3 }, { accountId });
    assert.deepEqual(store.getConfigSnapshot(accountId).friendBadTargets, [123456789, 987654321]);
});

test('清空指定好友会保存为空数组', () => {
    const accountId = 'friend-bad-targets-test';
    store.applyConfigSnapshot({ friendBadTargets: [] }, { accountId });
    assert.deepEqual(store.getConfigSnapshot(accountId).friendBadTargets, []);
    assert.deepEqual(store.getFriendBadTargets(accountId), []);
});
