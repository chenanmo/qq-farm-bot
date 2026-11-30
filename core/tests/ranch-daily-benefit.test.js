const assert = require('node:assert/strict');
const test = require('node:test');

const DAILY_PATH = require.resolve('../dist/services/ranch/daily');

function stub(modulePath, exports) {
    const resolved = require.resolve(modulePath);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function loadDaily(benefit) {
    delete require.cache[DAILY_PATH];
    stub('../dist/services/ranch/transport', { isUnlocked: () => true });
    stub('../dist/services/ranch/actions', {
        prepareAction: async () => ({ skipped: false, count: 0, expected: {}, rewards: [] }),
        operate: async () => ({ status: 'skipped', rewards: [], completed: 0 }),
    });
    stub('../dist/services/ranch/daily-share', {
        getState: () => ({ dateKey: '2026-11-29', claimed: false, canClaim: true, shared: true, rewards: [] }),
    });
    stub('../dist/services/ranch/daily-benefit', benefit);
    return require(DAILY_PATH);
}

test('商城福利暂不可领时不能标记当日完成，稍后还会重试', async () => {
    const daily = loadDaily({
        claim: async () => ({ skipped: true, claimed: false, rewards: [] }),
        getCachedState: () => null,
    });

    await daily.claimBenefit();
    const state = daily.getBenefitRoutineState();
    assert.equal(state.doneToday, false);
    assert.ok(state.nextCheckAt > Date.now(), '应安排后续重试');
    assert.equal(daily.getOverview(true, true, true).gifts[0].doneToday, false);
});

test('商城福利已经领取过时标记当日完成', async () => {
    const daily = loadDaily({
        claim: async () => ({ skipped: true, claimed: true, rewards: [] }),
        getCachedState: () => ({ claimed: true }),
    });

    await daily.claimBenefit();
    assert.equal(daily.getBenefitRoutineState().doneToday, true);
});

test('商城福利本次领取成功时标记当日完成', async () => {
    const daily = loadDaily({
        claim: async () => ({ skipped: false, claimed: true, rewards: [{ name: '牧场礼物', count: 1 }] }),
        getCachedState: () => null,
    });

    await daily.claimBenefit();
    assert.equal(daily.getBenefitRoutineState().doneToday, true);
});

test('游戏日期取每日分享的 dateKey，供牧场按日重置日常阶段', () => {
    const daily = loadDaily({
        claim: async () => ({ skipped: true, claimed: false, rewards: [] }),
        getCachedState: () => null,
    });
    assert.equal(daily.getDateKey(), '2026-11-29');
});
