const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');

// 状态文件名由 FARM_ACCOUNT_ID 推导，先设好再加载模块，避开真实账号的数据文件。
process.env.FARM_ACCOUNT_ID = 'friend-pet-sync-stop-test';

const petSyncPath = require.resolve('../dist/services/friend/pet-sync');
const { getDataFile } = require('../dist/config/runtime-paths');
const { getSystemDateKey } = require('../dist/utils/utils');

function stateFile() {
    const token = crypto.createHash('sha256').update(process.env.FARM_ACCOUNT_ID, 'utf8').digest('hex');
    return getDataFile(`friend-pet-sync-${token}.json`);
}

function cleanup() {
    try { fs.rmSync(stateFile()); } catch { /* 首次运行没有文件 */ }
    const token = crypto.createHash('sha256').update(process.env.FARM_ACCOUNT_ID, 'utf8').digest('hex');
    for (const prefix of ['friend-pet-', 'friend-protect-dogs-']) {
        try { fs.rmSync(getDataFile(`${prefix}${token}.json`)); } catch { /* 首次运行没有文件 */ }
    }
}

test.after(() => {
    try { require('../dist/services/friend/pet-sync').stopFriendPetSyncTimer(); } catch { /* 已清理 */ }
    cleanup();
});

test('手动停止只对当天生效：状态落盘，跨日后自动恢复', () => {
    cleanup();
    const petSync = require('../dist/services/friend/pet-sync');

    const result = petSync.stopFriendPetSyncForToday();
    assert.equal(result.stopped, true);
    assert.equal(result.date, getSystemDateKey());
    assert.equal(petSync.isFriendPetSyncStoppedToday(), true);
    assert.equal(petSync.getFriendPetSyncStatus().stoppedToday, true);

    // 状态必须落盘，进程重启或掉线重连后仍然生效
    const persisted = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    assert.equal(persisted.stoppedDateKey, getSystemDateKey());

    // 清掉驻留的跨日检查，避免测试进程被 5 分钟定时器拖住
    petSync.stopFriendPetSyncTimer();

    // 模拟跨日：文件里的停止日期是昨天，重新加载模块（丢弃内存态）
    fs.writeFileSync(stateFile(), JSON.stringify({ stoppedDateKey: '2000-01-01' }));
    delete require.cache[petSyncPath];
    const fresh = require('../dist/services/friend/pet-sync');
    assert.equal(fresh.isFriendPetSyncStoppedToday(), false);
    assert.equal(fresh.getFriendPetSyncStatus().stoppedToday, false);
    // 过期的停止标记会顺手清掉，不会在之后的启动里被误判
    assert.equal(JSON.parse(fs.readFileSync(stateFile(), 'utf8')).stoppedDateKey, '');
    fresh.stopFriendPetSyncTimer();
});

test('停止自动同步后手动同步仍然可用', async () => {
    cleanup();
    const petSync = require('../dist/services/friend/pet-sync');
    petSync.stopFriendPetSyncTimer();
    petSync.stopFriendPetSyncForToday();

    const result = await petSync.runManualFriendPetSync();
    // 未登录环境下会走到 not_logged_in；关键是不能再被 stopped_today 拦截。
    assert.notEqual(result.reason, 'stopped_today');
    petSync.stopFriendPetSyncTimer();
});
