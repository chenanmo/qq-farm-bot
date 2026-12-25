const assert = require('node:assert/strict');
const test = require('node:test');

// 上游 10a673e 协议兼容回归：StarSandGoods repeated item/cost、CloseFriend remark→f5 /
// privilege_setting→f15、CheckCanHelp 与密友帮收帮种权限类型。全部走 dist/utils/proto，不依赖网络/账号。
const { types, loadProto } = require('../dist/utils/proto');

test.before(async () => { await loadProto(); });

// StarSandGoods 未单独注册，经 ActivityOperateReply → ActivityData.catalog → StarSandGoodsList.goods 反射取得。
function starSandGoodsType() {
    return types.ActivityOperateReply.fields.data.resolvedType.fields.catalog.resolvedType.fields.goods.resolvedType;
}

test('StarSandGoods 的 item/cost 为 repeated，owned 为 int64，新字段编号正确', () => {
    const Goods = starSandGoodsType();
    assert.equal(Goods.fullName, '.gamepb.activitypb.StarSandGoods');
    assert.equal(Goods.fields.item.repeated, true);
    assert.equal(Goods.fields.cost.repeated, true);
    assert.equal(Goods.fields.owned.type, 'int64');
    assert.equal(Goods.fields.desc.id, 8);
    assert.equal(Goods.fields.diamond_cost_count.id, 9);
    assert.equal(Goods.fields.background_type.id, 10);
    assert.equal(Goods.fields.restriction_type.id, 11);
    assert.equal(Goods.fields.cond_hints.id, 13);
    assert.equal(Goods.fields.bonus_need.id, 14);
    assert.equal(Goods.fields.bonus_reward.id, 15);
    assert.equal(Goods.fields.bonus_progress.id, 16);
    assert.equal(Goods.fields.is_hide.id, 17);
    assert.equal(Goods.fields.blocked_by_ownership.id, 18);
});

test('StarSandGoods 能编解码 repeated item/cost 与 owned 新语义', () => {
    const Goods = starSandGoodsType();
    const body = Buffer.from(Goods.encode(Goods.create({
        goods_id: '123456',
        item: [{ item_id: '1001', count: '2' }, { item_id: '1002', count: '1' }],
        cost: [{ item_id: '999', count: '5' }],
        owned: '3',
        desc: Buffer.from('desc-text'),
        blocked_by_ownership: true,
        bonus_reward: [{ item_id: '2002', count: '1' }],
    })).finish());
    const decoded = Goods.decode(body);
    assert.equal(decoded.item.length, 2);
    assert.equal(Number(decoded.item[0].item_id), 1001);
    assert.equal(Number(decoded.item[1].count), 1);
    assert.equal(decoded.cost.length, 1);
    assert.equal(Number(decoded.cost[0].item_id), 999);
    assert.equal(Number(decoded.owned), 3);
    assert.equal(decoded.blocked_by_ownership, true);
    assert.equal(Buffer.from(decoded.desc).toString('utf8'), 'desc-text');
    assert.equal(decoded.bonus_reward.length, 1);
});

test('CloseFriend remark 在字段 5、privilege_setting 在字段 15', () => {
    const CloseFriend = types.GetCloseFriendsReply.fields.friends.resolvedType;
    assert.equal(CloseFriend.fields.remark.id, 5);
    assert.equal(CloseFriend.fields.privilege_setting.id, 15);
    assert.equal(CloseFriend.fields.privilege_setting.resolvedType.fullName, '.gamepb.closefriendpb.CloseFriendPrivilegeSetting');
    const body = Buffer.from(CloseFriend.encode(CloseFriend.create({
        gid: '1224669173',
        remark: '义父',
        privilege_setting: { disable_help_plant: true, disable_help_harvest: false },
    })).finish());
    const decoded = CloseFriend.decode(body);
    assert.equal(decoded.remark, '义父');
    assert.equal(decoded.privilege_setting.disable_help_plant, true);
    assert.equal(decoded.privilege_setting.disable_help_harvest, false);
});

test('CheckCanHelpRequest/Reply 已注册且可编解码', () => {
    assert.ok(types.CheckCanHelpRequest);
    assert.ok(types.CheckCanHelpReply);
    const reqBody = Buffer.from(types.CheckCanHelpRequest.encode(types.CheckCanHelpRequest.create({ host_gid: '1224669173' })).finish());
    const req = types.CheckCanHelpRequest.decode(reqBody);
    assert.equal(Number(req.host_gid), 1224669173);
    const rspBody = Buffer.from(types.CheckCanHelpReply.encode(types.CheckCanHelpReply.create({ can_help_plant: true, can_help_harvest: false })).finish());
    const rsp = types.CheckCanHelpReply.decode(rspBody);
    assert.equal(rsp.can_help_plant, true);
    assert.equal(rsp.can_help_harvest, false);
});

test('SetCloseFriendPrivilegeSettingRequest/Reply 与 CloseFriendPrivilegeSetting 已注册', () => {
    assert.ok(types.SetCloseFriendPrivilegeSettingRequest);
    assert.ok(types.SetCloseFriendPrivilegeSettingReply);
    assert.ok(types.CloseFriendPrivilegeSetting);
    const reqBody = Buffer.from(types.SetCloseFriendPrivilegeSettingRequest.encode(types.SetCloseFriendPrivilegeSettingRequest.create({
        gid: '1224669173', disable_help_plant: true, disable_help_harvest: true,
    })).finish());
    const req = types.SetCloseFriendPrivilegeSettingRequest.decode(reqBody);
    assert.equal(Number(req.gid), 1224669173);
    assert.equal(req.disable_help_plant, true);
    assert.equal(req.disable_help_harvest, true);
    const rspBody = Buffer.from(types.SetCloseFriendPrivilegeSettingReply.encode(types.SetCloseFriendPrivilegeSettingReply.create({
        setting: { disable_help_plant: true, disable_help_harvest: false },
    })).finish());
    const rsp = types.SetCloseFriendPrivilegeSettingReply.decode(rspBody);
    assert.equal(rsp.setting.disable_help_plant, true);
    assert.equal(rsp.setting.disable_help_harvest, false);
});
