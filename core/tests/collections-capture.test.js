const assert = require('node:assert/strict');
const path = require('node:path');
const protobuf = require('protobufjs');
const test = require('node:test');

const protoDir = path.join(__dirname, '../src/proto');
const protoRoot = new protobuf.Root();
protoRoot.loadSync([
    path.join(protoDir, 'corepb.proto'),
    path.join(protoDir, 'collectionpb.proto'),
], { keepCase: true });
const types = {
    GetCollectionsRequest: protoRoot.lookupType('gamepb.collectionpb.GetCollectionsRequest'),
    GetCollectionsReply: protoRoot.lookupType('gamepb.collectionpb.GetCollectionsReply'),
    UpgradeCollectionRequest: protoRoot.lookupType('gamepb.collectionpb.UpgradeCollectionRequest'),
    UpgradeCollectionReply: protoRoot.lookupType('gamepb.collectionpb.UpgradeCollectionReply'),
    ClaimCollectionRewardRequest: protoRoot.lookupType('gamepb.collectionpb.ClaimCollectionRewardRequest'),
    ClaimCollectionRewardReply: protoRoot.lookupType('gamepb.collectionpb.ClaimCollectionRewardReply'),
};

function encode(name, value) {
    return types[name].encode(types[name].fromObject(value)).finish();
}

function collectionsReply({ collections, currentScore, claimedScore }) {
    return encode('GetCollectionsReply', {
        details: [{
            category: 1,
            collections,
            claimed_reward_score: claimedScore,
            current_score: currentScore,
        }],
        display_slots: [],
    });
}

function harness(queue) {
    const calls = [];
    const networkPath = require.resolve('../dist/utils/network');
    const protoPath = require.resolve('../dist/utils/proto');
    const servicePath = require.resolve('../dist/services/collections');
    const savedNetwork = require.cache[networkPath];
    const savedProto = require.cache[protoPath];
    const savedService = require.cache[servicePath];

    require.cache[protoPath] = { id: protoPath, filename: protoPath, loaded: true, exports: { types } };
    require.cache[networkPath] = {
        id: networkPath,
        filename: networkPath,
        loaded: true,
        exports: {
            getUserState: () => ({ gid: 10001 }),
            sendMsgAsync: async (service, method, body) => {
                calls.push({ service, method, body: Buffer.from(body) });
                if (!queue.length) throw new Error('unexpected request ' + method);
                const next = queue.shift();
                assert.equal(next.method, method, '请求方法顺序');
                if (next.fail) throw next.fail;
                return { body: next.body };
            },
        },
    };
    delete require.cache[servicePath];
    const service = require(servicePath);
    return {
        service,
        calls,
        restore() {
            if (savedNetwork) require.cache[networkPath] = savedNetwork;
            else delete require.cache[networkPath];
            if (savedProto) require.cache[protoPath] = savedProto;
            else delete require.cache[protoPath];
            if (savedService) require.cache[servicePath] = savedService;
            else delete require.cache[servicePath];
        },
    };
}

test('藏品升星：按抓包流程发送 UpgradeCollection，回包缺 own_count 也能成功并回读最新快照', async () => {
    const initial = collectionsReply({
        collections: [{ collection_id: 720003, star_level: 1, own_count: 2 }, { collection_id: 720006, star_level: 1, own_count: 3 }],
        currentScore: 13280,
        claimedScore: 10500,
    });
    const reply = encode('UpgradeCollectionReply', {
        category: 1,
        collection_id: 720003,
        star_level: 2,
        current_score: 13760,
    });
    const fresh = collectionsReply({
        collections: [{ collection_id: 720003, star_level: 2, own_count: 0 }, { collection_id: 720006, star_level: 1, own_count: 3 }],
        currentScore: 13760,
        claimedScore: 10500,
    });
    const h = harness([
        { method: 'GetCollections', body: initial },
        { method: 'UpgradeCollection', body: reply },
        { method: 'GetCollections', body: fresh },
    ]);
    try {
        const result = await h.service.upgradeCollection({
            collectionId: 720003,
            expectedStarLevel: 1,
            expectedCosts: [{ itemId: 720003, count: 2 }, { itemId: 1001, count: 3000000 }],
        });
        const item = result.snapshot.series.flatMap(series => series.items).find(row => row.id === 720003);
        assert.equal(item.starLevel, 2);
        assert.equal(item.ownCount, '0');
        assert.equal(result.snapshot.score, 13760);
        const upgradeCall = h.calls.find(call => call.method === 'UpgradeCollection');
        const upgradeRequest = types.UpgradeCollectionRequest.decode(upgradeCall.body);
        assert.equal(upgradeRequest.category, 1);
        assert.equal(upgradeRequest.collection_id.toString(), '720003');
        assert.deepEqual(h.calls.map(call => call.method), ['GetCollections', 'UpgradeCollection', 'GetCollections']);
    } finally {
        h.restore();
    }
});

test('藏品激活：0→1 星按 UpgradeCollection 发送，并指向 CollectionService 与抓包字段一致', async () => {
    const initial = collectionsReply({
        collections: [{ collection_id: 720001, star_level: 0, own_count: 1 }],
        currentScore: 11480,
        claimedScore: 7800,
    });
    const reply = encode('UpgradeCollectionReply', {
        category: 1,
        collection_id: 720001,
        star_level: 1,
        current_score: 12080,
    });
    const fresh = collectionsReply({
        collections: [{ collection_id: 720001, star_level: 1, own_count: 0 }],
        currentScore: 12080,
        claimedScore: 7800,
    });
    const h = harness([
        { method: 'GetCollections', body: initial },
        { method: 'UpgradeCollection', body: reply },
        { method: 'GetCollections', body: fresh },
    ]);
    try {
        const result = await h.service.upgradeCollection({
            collectionId: 720001,
            expectedStarLevel: 0,
            expectedCosts: [{ itemId: 720001, count: 1 }],
        });
        const item = result.snapshot.series.flatMap(series => series.items).find(row => row.id === 720001);
        assert.equal(item.starLevel, 1);
        assert.equal(item.activated, true);
        const call = h.calls.find(row => row.method === 'UpgradeCollection');
        assert.equal(call.service, 'gamepb.collectionpb.CollectionService');
        assert.equal(types.UpgradeCollectionRequest.decode(call.body).collection_id.toString(), '720001');
    } finally {
        h.restore();
    }
});

test('藏品评分奖励：一次领取所有达标档，回包字段不完整时按回包兜底且不误报失败', async () => {
    const initial = collectionsReply({
        collections: [{ collection_id: 720003, star_level: 2, own_count: 0 }],
        currentScore: 14720,
        claimedScore: 10500,
    });
    const reply = encode('ClaimCollectionRewardReply', {
        current_score: 14720,
        claimed_reward_score: 14200,
        claimed_scores: [14200],
    });
    const fresh = collectionsReply({
        collections: [{ collection_id: 720003, star_level: 2, own_count: 0 }],
        currentScore: 14720,
        claimedScore: 14200,
    });
    const h = harness([
        { method: 'GetCollections', body: initial },
        { method: 'ClaimCollectionReward', body: reply },
        { method: 'GetCollections', body: fresh },
    ]);
    try {
        const result = await h.service.claimCollectionRewards();
        assert.equal(result.skipped, undefined);
        assert.equal(result.snapshot.claimedScore, 14200);
        assert.deepEqual(result.claimedScores, [14200]);
        const call = h.calls.find(row => row.method === 'ClaimCollectionReward');
        assert.equal(call.service, 'gamepb.collectionpb.CollectionService');
        assert.equal(types.ClaimCollectionRewardRequest.decode(call.body).category, 1);
        assert.deepEqual(h.calls.map(row => row.method), ['GetCollections', 'ClaimCollectionReward', 'GetCollections']);
    } finally {
        h.restore();
    }
});

test('藏品操作：写后回读失败也能用回包结果兜底成功；可领为空时跳过领取', async () => {
    const initial = collectionsReply({
        collections: [{ collection_id: 720006, star_level: 1, own_count: 3 }],
        currentScore: 14240,
        claimedScore: 14200,
    });
    const reply = encode('UpgradeCollectionReply', {
        category: 1,
        collection_id: 720006,
        star_level: 2,
        current_score: 14720,
        own_count: 1,
    });
    const h = harness([
        { method: 'GetCollections', body: initial },
        { method: 'UpgradeCollection', body: reply },
        { method: 'GetCollections', fail: new Error('read after write failed') },
    ]);
    try {
        const result = await h.service.upgradeCollection({
            collectionId: 720006,
            expectedStarLevel: 1,
            expectedCosts: [{ itemId: 720006, count: 2 }, { itemId: 1001, count: 3000000 }],
        });
        const item = result.snapshot.series.flatMap(series => series.items).find(row => row.id === 720006);
        assert.equal(item.starLevel, 2);
        assert.equal(item.ownCount, '1');
        assert.equal(result.snapshot.score, 14720);
    } finally {
        h.restore();
    }

    const h2 = harness([{ method: 'GetCollections', body: initial }]);
    try {
        const result = await h2.service.claimCollectionRewards();
        assert.equal(result.skipped, true);
        assert.equal(h2.calls.length, 1);
    } finally {
        h2.restore();
    }
});
