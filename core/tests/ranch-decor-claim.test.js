const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

// 先替换 transport.rpc，再加载 decor：prepareClaimDecorReward 的面板读取走 rpc('decor')。
const transport = require('../dist/services/ranch/transport');
transport.rpc = async (route, input) => {
    assert.equal(route, 'decor');
    assert.equal(Number(input?.panel_type), 1);
    return { panels: [{ panel_type: 3, entries: [
        { slot_index: 2, item_uid: 55, item_id: 2000001, drop: { pending_count: 2, cycle_count: 1, next_drop_at_ms: 1797000000000, interval_ms: 14400000 } },
        { slot_index: 3, item_uid: 56, item_id: 2000002, drop: { pending_count: 0 } },
    ] }] };
};
const decor = require('../dist/services/ranch/decor');

async function loadRoot() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/ranchdecorpb.proto'),
    ], { keepCase: true });
    return root;
}

test('ClaimDecorRewards 请求是 packed slot_index，抓包形态 0a0102', async () => {
    const root = await loadRoot();
    const requestType = root.lookupType('gamepb.ranchdecorpb.ClaimDecorRewardsRequest');
    const body = requestType.encode(requestType.fromObject({ slot_index: [2] })).finish();
    assert.equal(body.toString('hex'), '0a0102');
    assert.deepEqual(requestType.decode(body).slot_index.map(Number), [2]);
    // 空请求编码为 0 字节
    assert.equal(requestType.encode(requestType.fromObject({})).finish().length, 0);
});

test('ClaimDecorRewardsReply 解码奖励、更新面板与已领槽位', async () => {
    const root = await loadRoot();
    const replyType = root.lookupType('gamepb.ranchdecorpb.ClaimDecorRewardsReply');
    const body = replyType.encode(replyType.fromObject({
        rewards: [{ id: 300001, count: 2 }],
        updated_panel: {
            panel_type: 3,
            entries: [{ slot_index: 2, item_uid: 55, item_id: 2000001, drop: { pending_count: 0, cycle_count: 2, next_drop_at_ms: 1797000000000, interval_ms: 14400000 } }],
        },
        claimed_slot: { slot_index: 2, count: 2 },
    })).finish();
    const reply = replyType.decode(body);
    assert.equal(reply.rewards.length, 1);
    assert.equal(Number(reply.rewards[0].id), 300001);
    assert.equal(Number(reply.rewards[0].count), 2);
    assert.equal(Number(reply.claimed_slot.slot_index), 2);
    assert.equal(Number(reply.claimed_slot.count), 2);
    assert.equal(Number(reply.updated_panel.entries[0].drop.pending_count), 0);
    assert.equal(Number(reply.updated_panel.entries[0].drop.interval_ms), 14400000);
});

test('parsePanel 汇总待领闪耀礼包与礼包物品', () => {
    const panel = decor.parsePanel({
        panel_type: 3,
        entries: [
            { slot_index: 1, item_uid: 11, item_id: 2000001, drop: { pending_count: 2, cycle_count: 1, next_drop_at_ms: 1797000000000, interval_ms: 14400000 } },
            { item_uid: 12, item_id: 2000002 },
        ],
        slots: [],
    });
    assert.equal(panel.placed.length, 1);
    assert.equal(panel.placed[0].pendingGifts, 2);
    assert.equal(panel.placed[0].dropAmount, 1);
    assert.equal(panel.placed[0].dropIntervalMs, 14400000);
    assert.equal(panel.pendingGifts, 2);
    assert.equal(panel.nextDropAtMs, 1797000000000);
    assert.equal(panel.giftItem.id, 300001);
    assert.equal(panel.giftItem.count, '2');
    // 未放置条目没有掉落状态
    assert.equal(panel.available[0].pendingGifts, 0);
});

test('prepareClaimDecorReward 校验槽位、待领数量并生成请求载荷', async () => {
    const prepared = await decor.prepareClaimDecorReward(null, 2);
    assert.deepEqual(prepared.payload, { slot_index: [2] });
    assert.equal(prepared.marker.pendingGifts, 2);
    assert.equal(prepared.marker.itemId, 300001);
    assert.equal(prepared.expectedRewards.length, 1);
    assert.equal(prepared.expectedRewards[0].id, 300001);
    assert.equal(prepared.expectedRewards[0].count, '2');
    assert.match(prepared.label, /闪耀礼包/);
    // 槽位没有放置
    await assert.rejects(() => decor.prepareClaimDecorReward(null, 9), /没有放置闪耀动物/);
    // 槽位没有待领
    await assert.rejects(() => decor.prepareClaimDecorReward(null, 3), /暂无可领取的闪耀礼包/);
    // 非法槽位
    await assert.rejects(() => decor.prepareClaimDecorReward(null, 0), /请选择要领取的装扮位/);
});

test('verifyClaimDecorRewardReply 校验奖励、更新面板与槽位', () => {
    const marker = { slot: 2, pendingGifts: 2, itemId: 300001 };
    const ok = decor.verifyClaimDecorRewardReply({
        rewards: [{ id: 300001, count: 2 }],
        updated_panel: { panel_type: 3, entries: [{ slot_index: 2, item_uid: 55, item_id: 2000001, drop: { pending_count: 0 } }] },
        claimed_slot: { slot_index: 2, count: 2 },
    }, marker);
    assert.equal(ok.count, 2);
    assert.equal(ok.slot, 2);
    assert.equal(ok.rewards[0].id, 300001);

    // 奖励数量不匹配
    assert.throws(() => decor.verifyClaimDecorRewardReply({ rewards: [{ id: 300001, count: 1 }] }, marker), /闪耀礼包奖励不匹配/);
    // 奖励物品不对
    assert.throws(() => decor.verifyClaimDecorRewardReply({ rewards: [{ id: 1005, count: 2 }] }, marker), /闪耀礼包奖励不匹配/);
    // 更新面板里该槽位仍有待领
    assert.throws(() => decor.verifyClaimDecorRewardReply({
        rewards: [{ id: 300001, count: 2 }],
        updated_panel: { panel_type: 3, entries: [{ slot_index: 2, item_uid: 55, item_id: 2000001, drop: { pending_count: 1 } }] },
    }, marker), /领取尚未生效/);
    // 没有 updated_panel 时只按奖励判定
    const noPanel = decor.verifyClaimDecorRewardReply({ rewards: [{ id: 300001, count: 2 }] }, marker);
    assert.equal(noPanel.count, 2);
});