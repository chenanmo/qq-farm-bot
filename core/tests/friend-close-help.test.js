/**
 * 密友 4 级帮收 / 帮种（上游 85e2467 移植）：
 * - 巡访计划把「等级>=4 且未关闭权限」的密友标记为帮收/帮种目标；
 * - 密友服务映射 privilege_setting、生成可帮清单、设置权限请求只编码显式字段。
 */
const assert = require('node:assert/strict');
const test = require('node:test');

// 先给 network 打桩，再 require 被测服务（服务模块加载时就解构走 sendMsgAsync）。
const network = require('../dist/utils/network');
const captured = [];
const replies = new Map();
network.sendMsgAsync = async (service, method, body) => {
    captured.push({ service, method, body: Buffer.from(body || Buffer.alloc(0)) });
    return { body: Buffer.from(replies.get(method) || Buffer.alloc(0), 'hex') };
};

const { types, loadProto } = require('../dist/utils/proto');
const closeFriend = require('../dist/services/close-friend');
const { buildFriendVisitPlan } = require('../dist/services/friend/visit-plan');

test.before(async () => { await loadProto(); });

function friend(gid, extra = {}) {
    const { level = 10, steal = 0, dry = 0, weed = 0, insect = 0, name = `f${gid}` } = extra;
    return {
        gid,
        name,
        level,
        plant: { steal_plant_num: steal, dry_num: dry, weed_num: weed, insect_num: insect },
    };
}

function baseInput(overrides = {}) {
    return {
        friends: [],
        myGid: 999,
        blacklist: new Set(),
        stealEnabled: true,
        helpEnabled: true,
        badEnabled: false,
        helpAllowedForAll: true,
        protectDogBypassEnabled: false,
        getDogState: () => 'unknown',
        badBudget: 0,
        maxBadOnlyVisits: 0,
        ...overrides,
    };
}

// ===== 巡访计划 =====

test('密友帮权限表：等级够且未关闭权限的密友被标记为帮收/帮种目标', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 0 }), friend(2, { steal: 2 })],
        closeFriendHelp: new Map([
            [1, { harvest: true, plant: true }],
            [2, { harvest: true, plant: false }],
        ]),
    }));

    // 好友 1 本身无事可做，只因为密友帮权限才进农场
    assert.deepEqual(plan.visits.map(item => item.gid).sort(), [1, 2]);
    const byGid = new Map(plan.visits.map(item => [item.gid, item]));
    assert.equal(byGid.get(1).wantCloseHelpHarvest, true);
    assert.equal(byGid.get(1).wantCloseHelpPlant, true);
    assert.equal(byGid.get(2).wantCloseHelpHarvest, true);
    assert.equal(byGid.get(2).wantCloseHelpPlant, false);
    assert.equal(plan.closeHelpCount, 2);
});

test('没有密友帮权限的好友不受影响，普通目标照旧', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { dry: 2 }), friend(2, { steal: 1 })],
    }));
    assert.equal(plan.closeHelpCount, 0);
    assert.ok(plan.visits.every(item => item.wantCloseHelpHarvest === false && item.wantCloseHelpPlant === false));
    assert.equal(plan.helpCount, 1);
    assert.equal(plan.stealCount, 1);
});

test('权限表也接受普通对象形式（gid 字符串键）', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(7)],
        closeFriendHelp: { '7': { harvest: false, plant: true } },
    }));
    assert.equal(plan.visits.length, 1);
    assert.equal(plan.visits[0].wantCloseHelpPlant, true);
    assert.equal(plan.visits[0].wantCloseHelpHarvest, false);
});

// ===== 密友服务 =====

/** 构造一份 GetCloseFriends 回包：4 级未关权限 / 2 级 / 5 级关闭帮收。 */
function closeFriendsReplyHex() {
    const buf = types.GetCloseFriendsReply.encode(types.GetCloseFriendsReply.create({
        friends: [
            { gid: '1220537209', name: '沐月', relation_type: 3, relation_level: 4, privilege_setting: { disable_help_harvest: false, disable_help_plant: false } },
            { gid: '1224669173', name: '非仙', relation_type: 3, relation_level: 2 },
            { gid: '1224669174', name: '关闭者', relation_type: 3, relation_level: 5, privilege_setting: { disable_help_harvest: true, disable_help_plant: false } },
        ],
    })).finish();
    return Buffer.from(buf).toString('hex');
}

test('mapFriend：privilege_setting 映射为 disable 标志与 canHelp 布尔', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    replies.set('GetCloseFriends', closeFriendsReplyHex());

    const data = await closeFriend.fetchFriends();
    assert.equal(data.count, 3);
    const lv4 = data.friends.find(item => item.gid === '1220537209');
    assert.equal(lv4.relationLevel, 4);
    assert.deepEqual(lv4.privilegeSetting, { disableHelpPlant: false, disableHelpHarvest: false });
    assert.equal(lv4.canHelpHarvest, true);
    assert.equal(lv4.canHelpPlant, true);

    const lv2 = data.friends.find(item => item.gid === '1224669173');
    assert.equal(lv2.canHelpHarvest, false, '等级不足 4 级不能帮');
    assert.equal(lv2.canHelpPlant, false);

    const lv5 = data.friends.find(item => item.gid === '1224669174');
    assert.equal(lv5.canHelpHarvest, false, '对方关闭帮收');
    assert.equal(lv5.canHelpPlant, true);
});

test('fetchHelpableCloseFriends：只返回等级>=4 且至少一项权限未关闭的密友', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    replies.set('GetCloseFriends', closeFriendsReplyHex());

    const helpable = await closeFriend.fetchHelpableCloseFriends();
    assert.equal(helpable.size, 2);
    const lv4 = helpable.get(1220537209);
    assert.equal(lv4.level, 4);
    assert.equal(lv4.harvest, true);
    assert.equal(lv4.plant, true);
    const lv5 = helpable.get(1224669174);
    assert.equal(lv5.harvest, false);
    assert.equal(lv5.plant, true);
    assert.equal(helpable.has(1224669173), false, '2 级密友不进清单');
});

test('getCachedCloseFriendMap / ensureCloseFriendViewMap：缓存命中不重复发请求', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    replies.set('GetCloseFriends', closeFriendsReplyHex());

    let map = closeFriend.getCachedCloseFriendMap();
    assert.equal(map.size, 0, '未拉取前缓存为空');

    map = await closeFriend.ensureCloseFriendViewMap(false);
    assert.equal(map.size, 3);
    assert.equal(map.get(1220537209).relationLevel, 4);
    assert.equal(captured.filter(item => item.method === 'GetCloseFriends').length, 1);

    // TTL 内再次 ensure 不发请求
    map = await closeFriend.ensureCloseFriendViewMap(false);
    assert.equal(map.size, 3);
    assert.equal(captured.filter(item => item.method === 'GetCloseFriends').length, 1);

    // force 才重新拉取
    await closeFriend.ensureCloseFriendViewMap(true);
    assert.equal(captured.filter(item => item.method === 'GetCloseFriends').length, 2);
});

test('setPrivilegeSetting：只编码显式传入的布尔字段', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    const settingBuf = types.SetCloseFriendPrivilegeSettingReply.encode(types.SetCloseFriendPrivilegeSettingReply.create({
        setting: { disable_help_harvest: true, disable_help_plant: false },
    })).finish();
    replies.set('SetCloseFriendPrivilegeSetting', Buffer.from(settingBuf).toString('hex'));

    const result = await closeFriend.setPrivilegeSetting('1220537209', { disableHelpHarvest: true });
    assert.equal(result.ok, true);
    assert.equal(result.setting.disableHelpHarvest, true);
    assert.equal(result.setting.disableHelpPlant, false);

    const request = captured[captured.length - 1];
    assert.equal(request.method, 'SetCloseFriendPrivilegeSetting');
    const decoded = types.SetCloseFriendPrivilegeSettingRequest.decode(request.body);
    assert.equal(String(decoded.gid), '1220537209');
    assert.equal(decoded.disable_help_harvest, true);
    assert.equal(decoded.disable_help_plant, false);
});

test('setPrivilegeSetting：一项都不传直接报错', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    await assert.rejects(() => closeFriend.setPrivilegeSetting('1220537209', {}), /至少需要指定/);
});
