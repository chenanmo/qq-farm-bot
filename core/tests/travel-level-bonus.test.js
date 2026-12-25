const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const { createTravelService } = require('../dist/services/activity-center/travel');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/travel-capture.json'), 'utf8'));
const hex = (value) => Buffer.from(String(value || ''), 'hex');

async function loadTypes() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/travelpb.proto'),
        path.join(__dirname, '../src/proto/dogpb.proto'),
    ], { keepCase: true });
    const types = {};
    for (const name of [
        'TravelData',
        'GetTravelInfoRequest',
        'GetTravelInfoReply',
        'ListSentInvitesReply',
        'ListReceivedInvitesReply',
        'TravelLevelBonus',
        'GetTravelLevelBonusRequest',
        'GetTravelLevelBonusReply',
    ]) types[`Travel${name}`] = root.lookupType(`gamepb.travelpb.${name}`);
    for (const name of ['GetDogInfoRequest', 'GetDogInfoReply'])
        types[name] = root.lookupType(`gamepb.dogpb.${name}`);
    return types;
}

function buildHarness(types, replies) {
    const sent = [];
    const service = createTravelService({
        types,
        sendMsgAsync: async (serviceName, method, body) => {
            sent.push({ serviceName, method, body: Buffer.from(body) });
            if (replies[method] === undefined) throw new Error(`fixture 缺少 ${method} 回包`);
            return { body: hex(replies[method]), meta: { error_code: 0 } };
        },
        getBag: async () => ({ items: [] }),
        getBagItems: (bag) => bag.items || [],
        getServerTimeSec: () => 1796960000,
        int64String: (value) => (value == null ? '0' : String(value)),
        int64Number: (value) => Number(value || 0),
        itemDto: (item) => ({ id: String(item?.id ?? '0'), count: String(item?.count ?? '0'), name: '', image: '', rarity: 0 }),
        businessError: (code, message) => Object.assign(new Error(message), { code }),
        serializeMutation: (operation) => operation(),
        invitesRetryDelays: [0, 0, 0],
    });
    return { service, sent };
}

test('GetTravelLevelBonus 请求为空消息，回包解码 6 个万分比字段', async () => {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/travelpb.proto'),
    ], { keepCase: true });
    const requestType = root.lookupType('gamepb.travelpb.GetTravelLevelBonusRequest');
    assert.equal(requestType.encode(requestType.fromObject({})).finish().length, 0);
    const replyType = root.lookupType('gamepb.travelpb.GetTravelLevelBonusReply');
    const body = replyType.encode(replyType.fromObject({
        bonus: { duration_reduce: 500, base_exp_bonus: 1500, letter_prob_bonus: 500, hidden_rate_bonus: 1500, fatigue_reduce: 1000 },
    })).finish();
    const reply = replyType.decode(body);
    assert.equal(Number(reply.bonus.duration_reduce), 500);
    assert.equal(Number(reply.bonus.base_exp_bonus), 1500);
    assert.equal(Number(reply.bonus.letter_prob_bonus), 500);
    assert.equal(Number(reply.bonus.hidden_rate_bonus), 1500);
    assert.equal(Number(reply.bonus.fatigue_reduce), 1000);
    assert.equal(Number(reply.bonus.food_cost_reduce ?? 0), 0);
});

test('trip 分区返回 levelBonus 原始字段与官方顺序的加成行', async () => {
    const types = await loadTypes();
    const bonusBody = types.TravelGetTravelLevelBonusReply.encode(types.TravelGetTravelLevelBonusReply.fromObject({
        bonus: { duration_reduce: 500, base_exp_bonus: 1500, letter_prob_bonus: 500, hidden_rate_bonus: 1500, fatigue_reduce: 1000 },
    })).finish().toString('hex');
    const replies = {
        GetTravelInfo: fixture.replies.GetTravelInfo,
        ListSentInvites: fixture.replies.ListSentInvites,
        ListReceivedInvites: '',
        GetTravelLevelBonus: bonusBody,
    };
    const { service, sent } = buildHarness(types, replies);
    const activity = await service.getTravelTrip();
    assert.deepEqual(activity.levelBonus, {
        durationReduce: 500,
        baseExpBonus: 1500,
        letterProbBonus: 500,
        hiddenRateBonus: 1500,
        fatigueReduce: 1000,
        foodCostReduce: 0,
    });
    assert.deepEqual(activity.levelBonusLines, [
        '游历时长 -5%',
        '疲劳时间 -10%',
        '游历基础经验 +15%',
        '宠物来信概率 +5%',
        '进入隐藏地点概率 +15%',
    ]);
    const call = sent.find(entry => entry.method === 'GetTravelLevelBonus');
    assert.ok(call, '应发出 GetTravelLevelBonus 请求');
    assert.equal(call.body.length, 0);
});

test('GetTravelLevelBonus 失败时降级为 null，不拖垮旅行主流程', async () => {
    const types = await loadTypes();
    const replies = {
        GetTravelInfo: fixture.replies.GetTravelInfo,
        ListSentInvites: fixture.replies.ListSentInvites,
        ListReceivedInvites: '',
    };
    const { service } = buildHarness(types, replies);
    const activity = await service.getTravelTrip();
    assert.equal(activity.levelBonus, null);
    assert.deepEqual(activity.levelBonusLines, []);
    assert.ok(activity.trip, '旅行主数据仍应返回');
});

test('加成行百分比换算：万分比/100，0 值隐藏，非整数保留一位', async () => {
    const types = await loadTypes();
    const bonusBody = types.TravelGetTravelLevelBonusReply.encode(types.TravelGetTravelLevelBonusReply.fromObject({
        bonus: { duration_reduce: 150, food_cost_reduce: 2000 },
    })).finish().toString('hex');
    const replies = {
        GetTravelInfo: fixture.replies.GetTravelInfo,
        ListSentInvites: fixture.replies.ListSentInvites,
        ListReceivedInvites: '',
        GetTravelLevelBonus: bonusBody,
    };
    const { service } = buildHarness(types, replies);
    const activity = await service.getTravelTrip();
    assert.deepEqual(activity.levelBonusLines, ['游历时长 -1.5%', '食物金币价格 -20%']);
});