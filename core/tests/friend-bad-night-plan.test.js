const assert = require('node:assert/strict');
const test = require('node:test');

const plan = require('../dist/services/friend/bad-night-plan');

test('凌晨窗口只在 00:30–07:30 内打开', () => {
    assert.equal(plan.isBadNightWindowAt(29), false);
    assert.equal(plan.isBadNightWindowAt(30), true);
    assert.equal(plan.isBadNightWindowAt(449), true);
    assert.equal(plan.isBadNightWindowAt(450), false);
    assert.equal(plan.isBadNightWindowAt(0), false);
});

test('窗口外的调度等待下一个 00:30，今天已完成则排到明天', () => {
    assert.equal(plan.badNightDelayMinutes(30, false), 0);
    assert.equal(plan.badNightDelayMinutes(30, true), 1440);
    assert.equal(plan.badNightDelayMinutes(0, false), 30);
    assert.equal(plan.badNightDelayMinutes(90, false), 0);
    assert.equal(plan.badNightDelayMinutes(449, false), 0);
    assert.equal(plan.badNightDelayMinutes(450, false), 1020);
    assert.equal(plan.badNightDelayMinutes(600, false), 870);
});

test('先务农再捣乱：自己放过的地不再帮忙，额度按放草优先分配', () => {
    const status = {
        needWater: [1, 2],
        needWeed: [2, 3],
        needBug: [4],
        canPutWeed: [5, 6],
        canPutBug: [7, 8],
    };
    const actions = plan.planFriendBadActions(status, {
        weeds: [2],
        bugs: [7],
    }, 3);

    // 2 号地是自己放的草，自己无法再务农，必须从帮忙列表里排除。
    assert.deepEqual(actions.helpLands, [1, 3, 4]);
    assert.deepEqual(actions.weedLands, [5, 6]);
    // 放虫只看服务端当前 canPutBug；额度只剩 1 个，先给列表里的第一块。
    assert.deepEqual(actions.bugLands, [7]);
});

test('额度不足时放草优先，剩余额度才放虫', () => {
    const status = { canPutWeed: [1, 2], canPutBug: [3, 4] };
    assert.deepEqual(plan.planFriendBadActions(status, null, 1), {
        helpLands: [],
        weedLands: [1],
        bugLands: [],
    });
    assert.deepEqual(plan.planFriendBadActions(status, null, 3), {
        helpLands: [],
        weedLands: [1, 2],
        bugLands: [3],
    });
});

test('候选好友过滤黑名单/失效/自己，指定 GID 时只看指定好友', () => {
    const friends = [
        { gid: 1, name: '一号', level: 10 },
        { gid: 2, name: '二号', level: 30 },
        { gid: 3, name: '黑名单', level: 50 },
        { gid: 4, name: '失效', level: 60 },
        { gid: 5, name: '自己', level: 70 },
        { gid: 6, name: '六号', level: 20 },
    ];
    const base = {
        myGid: 5,
        blacklist: new Set([3]),
        invalid: new Set([4]),
        specified: new Set(),
        max: 20,
    };
    const all = plan.selectBadNightTargets(friends, base);
    assert.deepEqual(all.targets.map(item => item.gid), [2, 6, 1]);

    const specified = plan.selectBadNightTargets(friends, { ...base, specified: new Set([1, 6]) });
    assert.deepEqual(specified.targets.map(item => item.gid), [6, 1]);
});

test('有护主犬记录的好友优先访问', () => {
    const friends = [
        { gid: 1, name: '等级低但有护主犬', level: 10 },
        { gid: 2, name: '等级高但无护主犬', level: 50 },
    ];
    const result = plan.selectBadNightTargets(friends, {
        myGid: 99,
        blacklist: new Set(),
        invalid: new Set(),
        specified: new Set(),
        max: 20,
        isProtectDog: gid => gid === 1,
    });
    assert.deepEqual(result.targets.map(item => item.gid), [1, 2]);
    assert.equal(result.targets[0].protect, true);
});

test('超过单轮上限时按轮换窗口推进，下一轮从上次结束处继续', () => {
    const friends = [1, 2, 3, 4, 5].map(gid => ({ gid, level: gid }));
    const first = plan.selectBadNightTargets(friends, {
        myGid: 99, blacklist: new Set(), invalid: new Set(), specified: new Set(), max: 2, rotation: 0,
    });
    assert.deepEqual(first.targets.map(item => item.gid), [5, 4]);
    assert.equal(first.nextRotation, 2);

    const second = plan.selectBadNightTargets(friends, {
        myGid: 99, blacklist: new Set(), invalid: new Set(), specified: new Set(), max: 2, rotation: first.nextRotation,
    });
    assert.deepEqual(second.targets.map(item => item.gid), [3, 2]);
    assert.equal(second.nextRotation, 4);
});
