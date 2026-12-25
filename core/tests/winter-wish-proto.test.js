const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const protobuf = require('protobufjs');
const { types, loadProto } = require('../dist/utils/proto');

// 雪乡围炉（2026122200 组）协议回归：Wish 消息槽位、ShareReward 礼包字段与 ARK 类型注册。
const root = new protobuf.Root().loadSync(
    ['activitypb.proto', 'autumn-activities.proto'].map(n => path.join(__dirname, '../src/proto', n)),
    { keepCase: true },
);
const lookup = name => root.lookupType(`gamepb.activitypb.${name}`);

test.before(async () => { await loadProto(); });

test('ActivityData.wish=133 且 ActivityBodyWish 字段完整', () => {
    const ActivityData = types.ActivityData;
    assert.equal(ActivityData.fields.wish.id, 133);
    const Body = ActivityData.fields.wish.resolvedType;
    assert.equal(Body.fullName, '.gamepb.activitypb.ActivityBodyWish');
    assert.equal(Body.fields.total_wish_count.id, 1);
    assert.equal(Body.fields.special_progress.id, 2);
    assert.equal(Body.fields.owned_goods.repeated, true);
    assert.equal(Body.fields.daily_wish_count.id, 6);
});

test('WishDoRsp / WishGetHistoryRsp 字段编号正确', () => {
    const Rsp = types.ActivityOperateReply.fields.wish_do.resolvedType;
    assert.equal(Rsp.fullName, '.gamepb.activitypb.WishDoRsp');
    assert.equal(Rsp.fields.normal_rewards.id, 1);
    assert.equal(Rsp.fields.special_rewards.id, 2);
    assert.equal(Rsp.fields.drop_rewards.id, 3);
    assert.equal(Rsp.fields.costs.id, 4);
    assert.equal(Rsp.fields.discount_ticket_used.id, 5);
    assert.equal(Rsp.fields.newly_owned_goods.id, 8);
    assert.equal(Rsp.fields.cost_sources.id, 9);
    assert.equal(Rsp.fields.daily_wish_count.id, 11);
    const History = types.ActivityOperateReply.fields.wish_get_history.resolvedType;
    assert.equal(History.fullName, '.gamepb.activitypb.WishGetHistoryRsp');
    assert.equal(History.fields.records.id, 1);
});

test('AutumnOperateRequest 祈愿槽位 231/232', () => {
    const Req = types.AutumnOperateRequest;
    assert.equal(Req.fields.wish_do.id, 231);
    assert.equal(Req.fields.wish_get_history.id, 232);
    assert.equal(Req.fields.wish_do.resolvedType.fullName, '.gamepb.activitypb.WishDoReq');
    assert.equal(Req.fields.wish_get_history.resolvedType.fullName, '.gamepb.activitypb.WishGetHistoryReq');
});

test('ShareReward 礼包字段与 ARK 类型注册（1.18.3.29）', () => {
    const ShareReq = lookup('ShareRewardShareReq');
    assert.equal(ShareReq.fields.item_uid.id, 1);
    assert.equal(ShareReq.fields.item_id.id, 2);
    const Body = lookup('ActivityBodyShareReward');
    assert.equal(Body.fields.item_links.id, 2);
    const Link = Body.fields.item_links.resolvedType;
    assert.equal(Link.fullName, '.gamepb.activitypb.ShareRewardItemLinkSummary');
    assert.equal(Link.fields.item_id.id, 1);
    assert.equal(Link.fields.item_uid.id, 2);
    assert.equal(Link.fields.claimed_count.id, 3);
    assert.equal(Link.fields.claim_limit.id, 4);
    const ResolveReq = lookup('ShareRewardResolveArkReq');
    assert.equal(ResolveReq.fields.ark_token.id, 1);
    const ResolveRsp = lookup('ShareRewardResolveArkRsp');
    assert.equal(ResolveRsp.fields.rewards.id, 8);
    assert.equal(ResolveRsp.fields.ark_token.id, 9);
    const LogView = lookup('ShareRewardLogView');
    assert.equal(LogView.fields.rewards.id, 7);
    assert.ok(types.ShareRewardArk);
    assert.ok(types.ShareRewardArkClickParam);
});
