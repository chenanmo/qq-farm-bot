const assert = require('node:assert/strict');
const test = require('node:test');

const { createYishuHuanfuActivityService, isYishuHuanfuEnded } = require('../dist/services/activity-center/yishuhuanfu');

test('ended Yishu Huanfu never queries gateway or bag', async () => {
    const activeSec = Math.floor(Date.parse('2026-11-30T12:00:00+08:00') / 1000);
    const endedSec = Math.floor(Date.parse('2026-12-10T00:00:00+08:00') / 1000);
    assert.equal(isYishuHuanfuEnded(activeSec), false);
    assert.equal(isYishuHuanfuEnded(endedSec), true);

    let rpcCalls = 0;
    let bagCalls = 0;
    const service = createYishuHuanfuActivityService({
        types: {},
        sendMsgAsync: async () => { rpcCalls += 1; throw new Error('should not call gateway'); },
        getBag: async () => { bagCalls += 1; throw new Error('should not read bag'); },
        getSystemDateKey: () => '2026-12-10',
        getServerTimeSec: () => endedSec,
        int64String: value => String(value ?? '0'),
        int64Number: value => Number(value || 0),
        bytesToText: value => String(value || ''),
        itemDto: value => ({ id: String(value.item_id), count: String(value.count) }),
        getItemImageById: () => '',
        textContent: () => '',
        businessError: (code, message) => Object.assign(new Error(message), { code }),
        positiveDecimal: value => String(value),
        activityWindowIsActive: () => false,
        readBagBalances: () => new Map(),
        serializeMutation: operation => operation(),
        getActivityCenterSnapshot: async () => ({}),
        getUserState: () => ({ gid: '999' }),
        shareKeyStore: {},
    });
    await assert.rejects(service.getCurrentYishuHuanfuActivity(), error => error.code === 'YSHF_INACTIVE');
    assert.equal(rpcCalls, 0);
    assert.equal(bagCalls, 0);
});
