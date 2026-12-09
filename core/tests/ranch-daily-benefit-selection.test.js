const assert = require('node:assert/strict');
const test = require('node:test');

const BENEFIT_PATH = require.resolve('../dist/services/ranch/daily-benefit');
const TRANSPORT_PATH = require.resolve('../dist/services/ranch/transport');
const SHARE_PATH = require.resolve('../dist/services/ranch/daily-share');

function good(overrides = {}) {
    return {
        goods_id: '2002',
        name: '测试福利',
        is_free: true,
        price: { count: '0' },
        purchase_limit: { limit_type: 1, limit_count: '1', bought_count: '0' },
        is_available: true,
        is_owned: false,
        ad_only: false,
        share: null,
        reward_items: [{ id: '80001', count: '1' }],
        ...overrides,
    };
}

function load(rpcImpl, dateKey = '2026-12-09') {
    delete require.cache[BENEFIT_PATH];
    require.cache[TRANSPORT_PATH] = {
        id: TRANSPORT_PATH,
        filename: TRANSPORT_PATH,
        loaded: true,
        exports: { rpc: rpcImpl, inScene: (fn) => fn() },
    };
    require.cache[SHARE_PATH] = {
        id: SHARE_PATH,
        filename: SHARE_PATH,
        loaded: true,
        exports: { getState: () => ({ dateKey, claimed: false, canClaim: true }) },
    };
    return require(BENEFIT_PATH);
}

test('每日福利识别：历史 goods_id=2001 存在时优先使用', () => {
    const benefit = load(async () => ({ goods_list: [] }));
    const picked = benefit.selectDailyBenefitGood([
        good({ goods_id: '2013', reward_items: [{ id: '80001', count: '1' }] }),
        good({ goods_id: '2001', reward_items: [{ id: '1001', count: '1' }] }),
    ]);
    assert.equal(picked.goods_id, '2001');
});

test('每日福利识别：2001 不存在时按免费/每日限购 1/化肥奖励兜底', () => {
    const benefit = load(async () => ({ goods_list: [] }));
    const picked = benefit.selectDailyBenefitGood([
        good({ goods_id: '2002', reward_items: [{ id: '1001', count: '1' }] }),
        good({ goods_id: '2013', reward_items: [{ id: '80001', count: '2' }] }),
    ]);
    assert.equal(picked.goods_id, '2013');
});

test('每日福利识别：非免费、限购非 1、不可买的商品不参与兜底', () => {
    const benefit = load(async () => ({ goods_list: [] }));
    assert.equal(benefit.selectDailyBenefitGood([
        good({ goods_id: '2013', is_free: false }),
        good({ goods_id: '2014', purchase_limit: { limit_type: 1, limit_count: '2', bought_count: '0' } }),
        good({ goods_id: '2015', is_available: false }),
    ]), null);
});

test('读取时优先查 slot6 的非手动列表，并识别兜底商品', async () => {
    const calls = [];
    const benefit = load(async (_method, payload) => {
        calls.push(payload);
        return { goods_list: payload.slot_type === 6 && payload.is_manual_open === false
            ? [good({ goods_id: '2013' })]
            : [] };
    });

    const state = await benefit.read();
    assert.equal(calls[0].slot_type, 6);
    assert.equal(calls[0].is_manual_open, false);
    assert.equal(state.available, true);
    assert.equal(state.goodsId, '2013');
    assert.equal(state.slotType, 6);
    assert.equal(state.isManualOpen, false);
    assert.equal(state.claimed, false);
});

test('2001 已购买时识别为今日已领取，不再兜底购买其它商品', async () => {
    const benefit = load(async (_method, payload) => ({
        goods_list: payload.slot_type === 6 && payload.is_manual_open === false
            ? [
                good({ goods_id: '2001', purchase_limit: { limit_type: 1, limit_count: '1', bought_count: '1' } }),
                good({ goods_id: '2013' }),
            ]
            : [],
    }));

    const state = await benefit.read();
    assert.equal(state.claimed, true);
    assert.equal(state.available, false);
    assert.equal(state.goodsId, '2001');
    assert.equal(state.reason, '今日已领取');
});
