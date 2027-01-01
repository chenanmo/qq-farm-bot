const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'account-config-copy-'));
process.env.FARM_DATA_DIR = dataDir;

const store = require('../dist/models/store');
const { buildConfigCopySnapshot } = require('../dist/models/store/account-config-copy');
const { createDataProvider } = require('../dist/runtime/data-provider');

test.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function seedSource() {
    const sourceId = 'copy-source';
    store.applyConfigSnapshot({
        plantingStrategy: 'max_profit',
        preferredSeedId: 20059,
        friendBlacklist: [1001, 1002],
        friendBadTargets: [2001],
        ranchFriendBlacklist: [3001],
        plantBlacklist: [4001],
        stealDelaySeconds: 9,
        intervals: { farmMin: 11, farmMax: 22 },
        friendQuietHours: { enabled: true, start: '22:30', end: '06:30' },
        automation: {
            farm: false,
            task: false,
            travel_auto_invite_uids: ['50001'],
            travel_auto_accept_uids: ['50002'],
            ranch_harvest: false,
            ranch_check_min_seconds: 321,
            ranch_strategy: 'preferred',
            ranch_coop_animal: 60001,
            restaurant_auto_enabled: true,
            restaurant_auto_upgrade_facilities: true,
            restaurant_interval_min_minutes: 12,
            restaurant_interval_max_minutes: 24,
            restaurant_friend_gids: ['1001'],
            restaurant_friend_blacklist: ['1002'],
            restaurant_decor_gift_gids: ['1003'],
        },
    }, { accountId: sourceId, persist: false });
    return sourceId;
}

test('buildConfigCopySnapshot splits scopes and keeps friend-ID settings optional', () => {
    const sourceId = seedSource();
    const source = store.getConfigSnapshot(sourceId);

    const farm = buildConfigCopySnapshot(source, { scopes: { farm: true } });
    assert.equal(farm.automation.farm, false);
    assert.equal(farm.automation.task, false);
    assert.equal(farm.automation.ranch_harvest, undefined);
    assert.equal(farm.automation.restaurant_auto_enabled, undefined);
    assert.equal(farm.automation.travel_auto_invite_uids, undefined);
    assert.equal(farm.plantingStrategy, 'max_profit');
    assert.equal(farm.friendBlacklist, undefined);
    assert.equal(farm.friendBadTargets, undefined);
    assert.equal(farm.ranchFriendBlacklist, undefined);
    assert.deepEqual(farm.plantBlacklist, [4001]);
    assert.equal(farm.stealDelaySeconds, 9);
    assert.equal(farm.intervals.farmMin, 11);
    assert.equal(farm.friendQuietHours.enabled, true);

    const ranch = buildConfigCopySnapshot(source, { scopes: { ranch: true } });
    assert.equal(ranch.automation.ranch_harvest, false);
    assert.equal(ranch.automation.ranch_check_min_seconds, 321);
    assert.equal(ranch.automation.farm, undefined);
    assert.equal(ranch.automation.restaurant_auto_enabled, undefined);
    assert.equal(ranch.ranchFriendBlacklist, undefined);

    const restaurant = buildConfigCopySnapshot(source, { scopes: { restaurant: true } });
    assert.equal(restaurant.automation.restaurant_auto_enabled, true);
    assert.equal(restaurant.automation.restaurant_auto_upgrade_facilities, true);
    assert.equal(restaurant.automation.restaurant_interval_min_minutes, 12);
    assert.equal(restaurant.automation.restaurant_friend_gids, undefined);
    assert.equal(restaurant.automation.restaurant_friend_blacklist, undefined);
    assert.equal(restaurant.automation.restaurant_decor_gift_gids, undefined);
    assert.equal(restaurant.automation.farm, undefined);
    assert.equal(restaurant.automation.ranch_harvest, undefined);

    const withIds = buildConfigCopySnapshot(source, {
        scopes: { farm: true, ranch: true, restaurant: true },
        includeFriendIds: true,
    });
    assert.deepEqual(withIds.automation.travel_auto_invite_uids, ['50001']);
    assert.deepEqual(withIds.automation.travel_auto_accept_uids, ['50002']);
    assert.deepEqual(withIds.automation.restaurant_friend_gids, ['1001']);
    assert.deepEqual(withIds.automation.restaurant_friend_blacklist, ['1002']);
    assert.deepEqual(withIds.automation.restaurant_decor_gift_gids, ['1003']);
    assert.deepEqual(withIds.friendBlacklist, [1001, 1002]);
    assert.deepEqual(withIds.friendBadTargets, [2001]);
    assert.deepEqual(withIds.ranchFriendBlacklist, [3001]);
});

test('copy preserves target friend IDs unless includeFriendIds is enabled and syncs non-ID settings', () => {
    const sourceId = seedSource();
    const targetId = 'copy-target';
    store.applyConfigSnapshot({
        plantingStrategy: 'level',
        intervals: { farmMin: 30, farmMax: 40 },
        friendBlacklist: [9999],
        friendBadTargets: [8888],
        ranchFriendBlacklist: [7777],
        automation: {
            farm: true,
            travel_auto_invite_uids: ['66666'],
            ranch_harvest: true,
            restaurant_auto_enabled: false,
            restaurant_friend_gids: ['5555'],
            restaurant_decor_gift_gids: ['4444'],
        },
    }, { accountId: targetId, persist: false });

    const source = store.getConfigSnapshot(sourceId);
    const copyWithoutIds = buildConfigCopySnapshot(source, {
        scopes: { farm: true, ranch: true, restaurant: true },
    });
    store.applyConfigSnapshot(copyWithoutIds, { accountId: targetId, persist: false });
    const kept = store.getConfigSnapshot(targetId);
    assert.equal(kept.automation.farm, false);
    assert.equal(kept.automation.ranch_harvest, false);
    assert.equal(kept.automation.restaurant_auto_enabled, true);
    assert.equal(kept.plantingStrategy, 'max_profit');
    assert.equal(kept.intervals.farmMin, 11);
    assert.deepEqual(kept.automation.travel_auto_invite_uids, ['66666']);
    assert.deepEqual(kept.friendBlacklist, [9999]);
    assert.deepEqual(kept.friendBadTargets, [8888]);
    assert.deepEqual(kept.ranchFriendBlacklist, [7777]);
    assert.deepEqual(kept.automation.restaurant_friend_gids, ['5555']);
    assert.deepEqual(kept.automation.restaurant_decor_gift_gids, ['4444']);

    const copyWithIds = buildConfigCopySnapshot(source, {
        scopes: { farm: true, ranch: true, restaurant: true },
        includeFriendIds: true,
    });
    store.applyConfigSnapshot(copyWithIds, { accountId: targetId, persist: false });
    const replaced = store.getConfigSnapshot(targetId);
    assert.deepEqual(replaced.automation.travel_auto_invite_uids, ['50001']);
    assert.deepEqual(replaced.friendBlacklist, [1001, 1002]);
    assert.deepEqual(replaced.friendBadTargets, [2001]);
    assert.deepEqual(replaced.ranchFriendBlacklist, [3001]);
    assert.deepEqual(replaced.automation.restaurant_friend_gids, ['1001']);
    assert.deepEqual(replaced.automation.restaurant_friend_blacklist, ['1002']);
    assert.deepEqual(replaced.automation.restaurant_decor_gift_gids, ['1003']);
});

test('provider copySettings resolves targets, ignores source, applies copy and reports saved results', async () => {
    const sourceId = seedSource();
    const targets = ['provider-target'];
    const provider = createDataProvider({
        workers: {},
        globalLogs: [],
        accountLogs: [],
        store,
        getAccounts: () => ({ accounts: [{ id: sourceId }, { id: 'provider-target' }, { id: 'provider-other' }] }),
        callWorkerApi: async () => ({ appliedRevision: 1 }),
        buildDefaultStatus: () => ({}),
        normalizeStatusForPanel: data => data,
        filterLogs: list => list,
        addAccountLog: () => {},
        nextConfigRevision: () => 123,
        broadcastConfigToWorkers: () => {},
        buildConfigSnapshotForAccount: () => ({}),
        startWorker: () => true,
        stopWorker: () => {},
        restartWorker: () => {},
    });
    store.applyConfigSnapshot({
        friendBlacklist: [123],
        automation: { farm: true, restaurant_friend_gids: ['321'] },
    }, { accountId: 'provider-target', persist: false });

    const result = await provider.copySettings(sourceId, {
        targetAccountIds: ['provider-target', sourceId, 'provider-missing'],
        scopes: { farm: true, ranch: false, restaurant: true },
        includeFriendIds: false,
    });
    assert.deepEqual(result.targetAccountIds, targets);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].accountId, 'provider-target');
    assert.equal(result.results[0].saved, true);
    assert.equal(result.results[0].status, 'stopped');
    const targetConfig = store.getConfigSnapshot('provider-target');
    assert.equal(targetConfig.automation.farm, false);
    assert.equal(targetConfig.automation.restaurant_auto_enabled, true);
    assert.equal(targetConfig.automation.ranch_harvest, true);
    assert.deepEqual(targetConfig.friendBlacklist, [123]);
    assert.deepEqual(targetConfig.automation.restaurant_friend_gids, ['321']);

    await assert.rejects(
        provider.copySettings(sourceId, { targetAccountIds: [sourceId], scopes: { farm: true } }),
        /目标账号/,
    );
});

test('settings copy route validates accounts and forwards scopes/includeFriendIds to provider', async () => {
    const routes = new Map();
    const calls = [];
    const logs = [];
    const { mountAccountRoutes } = require('../dist/controllers/admin/account-routes');
    mountAccountRoutes({
        get() {},
        post(route, handler) { routes.set(route, handler); },
        delete() {},
        put() {},
    }, {
        provider: {
            getAccounts: () => ({ accounts: [{ id: 'src', name: '源账号' }, { id: 'dst', name: '目标账号' }] }),
            resolveAccountId: ref => String(ref || ''),
            copySettings: async (sourceId, payload) => {
                calls.push({ sourceId, payload });
                return { results: [{ accountId: 'dst', confirmed: true }] };
            },
            addAccountLog: (...args) => logs.push(args),
        },
    });
    const handler = routes.get('/api/settings/copy');
    assert.equal(typeof handler, 'function');
    const invoke = async body => {
        let response;
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(value) { response = value; return this; },
        };
        await handler({ body }, res);
        return { response, statusCode: res.statusCode };
    };

    const ok = await invoke({
        sourceAccountId: 'src',
        targetAccountIds: ['dst', 'src'],
        scopes: { farm: true, ranch: false, restaurant: true },
        includeFriendIds: false,
    });
    assert.equal(ok.response.ok, true);
    assert.deepEqual(calls[0], {
        sourceId: 'src',
        payload: { targetAccountIds: ['dst'], scopes: { farm: true, ranch: false, restaurant: true }, includeFriendIds: false },
    });
    assert.equal(logs.length, 1);
    assert.match(logs[0][1], /源账号 → 目标账号/);

    const noScope = await invoke({ sourceAccountId: 'src', targetAccountIds: ['dst'], scopes: {} });
    assert.equal(noScope.statusCode, 400);
    assert.equal(noScope.response.ok, false);

    const missingTarget = await invoke({ sourceAccountId: 'src', targetAccountIds: ['nope'], scopes: { farm: true } });
    assert.equal(missingTarget.statusCode, 400);

    const sameSource = await invoke({ sourceAccountId: 'src', targetAccountIds: ['src'], scopes: { farm: true } });
    assert.equal(sameSource.statusCode, 400);
});
