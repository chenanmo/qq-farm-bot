const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const { createYishuHuanfuActivityService } = require('../dist/services/activity-center/yishuhuanfu');

const UUID = '0d0e525c-1f3e-4133-89d6-da336d845e29';
const ACTIVITY_ID = '2026111708';
const TODAY = '2026-11-30';
const OWN_GID = '999';
const FRIEND_GID = '111';

async function loadTypes() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/activitypb.proto'),
        path.join(__dirname, '../src/proto/corepb.proto'),
    ], { keepCase: true });
    const pick = name => root.lookupType(`gamepb.activitypb.${name}`);
    return {
        GetGroupRequest: pick('GetGroupRequest'),
        GetGroupReply: pick('GetGroupReply'),
        YshfShopQueryRequest: pick('YshfShopQueryRequest'),
        YshfShopQueryReply: pick('YshfShopQueryReply'),
        ActivityOperateReply: pick('ActivityOperateReply'),
    };
}

function businessError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function createHarness(types) {
    const keys = new Map([[FRIEND_GID, {
        shareKey: UUID,
        activityId: ACTIVITY_ID,
        dateKey: TODAY,
        source: 'share',
    }]]);
    let removeCalls = 0;

    const shareKeyStore = {
        listYishuShareKeys: () => keys,
        readYishuShareKey: (gid) => keys.get(String(gid)) || null,
        findYishuShareKey: (gid, dateKey) => {
            const entry = keys.get(String(gid));
            if (!entry) return null;
            if (dateKey && entry.dateKey && entry.dateKey !== dateKey) return null;
            return { shareKey: entry.shareKey, activityId: entry.activityId };
        },
        writeYishuShareKey: () => true,
        removeYishuShareKey: (gid) => {
            removeCalls += 1;
            return keys.delete(String(gid));
        },
        normalizeShareKey: value => String(value || ''),
    };

    const groupReply = types.GetGroupReply.encode(types.GetGroupReply.create({
        group: {
            children: [{
                activity: {
                    activity_id: ACTIVITY_ID,
                    name: '以薯换福',
                    begin_time: '0',
                    end_time: '9999999999',
                },
                yishuhuanfu: {},
            }],
        },
    })).finish();

    const sendMsgAsync = async (service, method, body) => {
        if (service === 'gamepb.activitypb.ActivityService' && method === 'GetGroup') {
            return { body: Buffer.from(groupReply) };
        }
        if (service === 'gamepb.activitypb.ActivityService' && method === 'Operate') {
            const request = types.YshfShopQueryRequest.decode(body);
            const gid = String(request.params.shop_gid);
            if (gid === FRIEND_GID) {
                // 1034184：服务端用「链接失效」当说辞，实际是本账号被限。
                throw Object.assign(new Error('code=1034184 分享链接已失效，请重新联系店主分享'), {
                    code: '1034184',
                    errorMessage: '分享链接已失效，请重新联系店主分享',
                });
            }
            return {
                body: Buffer.from(types.YshfShopQueryReply.encode(types.YshfShopQueryReply.create({
                    quote: {
                        base_price: '100',
                        bonus_price: '0',
                        quota: '8000',
                        shop: { gid: OWN_GID, name: '我的铺子', avatar: '', level: '1' },
                    },
                    can_sell: true,
                })).finish()),
            };
        }
        throw new Error(`unexpected rpc ${service}.${method}`);
    };

    const service = createYishuHuanfuActivityService({
        types,
        sendMsgAsync,
        getBag: async () => ({}),
        getSystemDateKey: () => TODAY,
        getServerTimeSec: () => Math.floor(Date.parse('2026-11-30T12:00:00+08:00') / 1000),
        int64String: value => String(value ?? '0'),
        int64Number: value => Number(value || 0),
        bytesToText: value => (value ? Buffer.from(value).toString('utf8') : ''),
        itemDto: value => ({ id: String(value.item_id), count: String(value.count) }),
        getItemImageById: () => '',
        textContent: () => '',
        businessError,
        positiveDecimal: value => String(value),
        activityWindowIsActive: () => true,
        readBagBalances: () => new Map([['20307', '0'], ['1032', '0'], ['1033', '0']]),
        serializeMutation: operation => operation(),
        getActivityCenterSnapshot: async () => ({}),
        getUserState: () => ({ gid: OWN_GID }),
        shareKeyStore,
    });

    return { service, keys, get removeCalls() { return removeCalls; } };
}

test('1034184 按本账号风控处理：不删除共享分享标识', async () => {
    const types = await loadTypes();
    const harness = createHarness(types);

    const result = await harness.service.scanYishuHuanfuFriendShops({ force: true });

    assert.equal(result.blockedKeyCount, 1);
    assert.equal(result.blockedShops[0].gid, FRIEND_GID);
    assert.match(result.message, /本账号/);
    // 关键：被挡回来的铺子标识必须保留，别的账号当天还能用。
    assert.equal(harness.removeCalls, 0);
    assert.ok(harness.keys.has(FRIEND_GID));
    assert.equal(result.shops.some(shop => shop.gid === FRIEND_GID), false);
});
