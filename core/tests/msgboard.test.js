const assert = require('node:assert/strict');
const path = require('node:path');
const protobuf = require('protobufjs');
const test = require('node:test');

const protoRoot = new protobuf.Root().loadSync(path.join(__dirname, '../src/proto/msgboardpb.proto'), { keepCase: true });
const types = {
    MsgBoardProfileRequest: protoRoot.lookupType('gamepb.msgboardpb.GetMsgBoardProfileRequest'),
    MsgBoardProfileResponse: protoRoot.lookupType('gamepb.msgboardpb.GetMsgBoardProfileResponse'),
    MsgBoardProfile: protoRoot.lookupType('gamepb.msgboardpb.MsgBoardProfile'),
    MsgBoardWelcomeRecord: protoRoot.lookupType('gamepb.msgboardpb.WelcomeRecord'),
    MsgBoardListRequest: protoRoot.lookupType('gamepb.msgboardpb.GetMessageListRequest'),
    MsgBoardListResponse: protoRoot.lookupType('gamepb.msgboardpb.GetMessageListResponse'),
    MsgBoardMessageInfo: protoRoot.lookupType('gamepb.msgboardpb.MessageInfo'),
    MsgBoardReplyInfo: protoRoot.lookupType('gamepb.msgboardpb.ReplyInfo'),
    MsgBoardIntimacyRelation: protoRoot.lookupType('gamepb.msgboardpb.IntimacyRelation'),
    MsgBoardPostMessageRequest: protoRoot.lookupType('gamepb.msgboardpb.PostMessageRequest'),
    MsgBoardPostMessageResponse: protoRoot.lookupType('gamepb.msgboardpb.PostMessageResponse'),
    MsgBoardPostReplyRequest: protoRoot.lookupType('gamepb.msgboardpb.PostReplyRequest'),
    MsgBoardPostReplyResponse: protoRoot.lookupType('gamepb.msgboardpb.PostReplyResponse'),
    MsgBoardLikeEntryRequest: protoRoot.lookupType('gamepb.msgboardpb.LikeEntryRequest'),
    MsgBoardLikeEntryResponse: protoRoot.lookupType('gamepb.msgboardpb.LikeEntryResponse'),
    MsgBoardDeleteEntryRequest: protoRoot.lookupType('gamepb.msgboardpb.DeleteEntryRequest'),
    MsgBoardDeleteEntryResponse: protoRoot.lookupType('gamepb.msgboardpb.DeleteEntryResponse'),
    MsgBoardPinEntryRequest: protoRoot.lookupType('gamepb.msgboardpb.PinEntryRequest'),
    MsgBoardPinEntryResponse: protoRoot.lookupType('gamepb.msgboardpb.PinEntryResponse'),
};

const SELF_GID = 10001;
const OTHER_GID = 20002;
const MESSAGE_ID = 'msg_10001_demo';
const REPLY_ID = 'rpy_10001_demo';

function encode(name, value) {
    const type = types[name];
    return type.encode(type.fromObject(value)).finish();
}

function replyRow(overrides = {}) {
    return {
        id: REPLY_ID,
        gid: SELF_GID,
        author_gid: SELF_GID,
        author_name: '测试号',
        author_avatar: '',
        content: '测试回复',
        create_time: 1798000300,
        like_count: 1,
        is_liked: true,
        author_level: 100,
        reply_to_gid: OTHER_GID,
        reply_to_name: '访客',
        parent_id: MESSAGE_ID,
        reply_to_reply_id: '',
        ...overrides,
    };
}

function messageRow(overrides = {}) {
    return {
        id: MESSAGE_ID,
        gid: SELF_GID,
        author_gid: OTHER_GID,
        author_name: '访客',
        author_avatar: 'https://example.invalid/avatar.png',
        content: '测试留言内容',
        create_time: 1798000000,
        like_count: 2,
        is_liked: true,
        author_level: 88,
        visibility: 1,
        author_avatar_frame_id: 2166,
        author_avatar_frame_type: 1,
        pinned_time: 1798000100,
        replies: [replyRow()],
        reply_count: 1,
        intimacy_relation: { relation_type: 1, level: 3, intimacy: 940 },
        ...overrides,
    };
}

function profileRow() {
    return {
        welcome_message: '欢迎留言',
        welcome_updated_time: 1798000000,
        welcome_record: {
            content: '欢迎留言',
            updated_time: 1798000000,
            entry_id: 'welcome_10001_1798000000',
            like_count: 0,
            is_liked: false,
        },
        msgboard_closed: false,
        message_unread_count: 1,
        notification_unread_count: 0,
        subscribe_template_id: 'tmpl',
        last_auth_set_time: 1797000000,
        qq_subscribe_jump_url: '',
        welcome_just_updated: false,
    };
}

function harness(overrides = {}) {
    const calls = [];
    const state = { profile: profileRow(), messages: [messageRow()], hasMore: true, ...overrides };
    const networkPath = require.resolve('../dist/utils/network');
    const protoPath = require.resolve('../dist/utils/proto');
    const servicePath = require.resolve('../dist/services/msgboard');
    const savedNetwork = require.cache[networkPath];
    const savedProto = require.cache[protoPath];
    const savedService = require.cache[servicePath];

    require.cache[protoPath] = {
        id: protoPath,
        filename: protoPath,
        loaded: true,
        exports: { types },
    };
    require.cache[networkPath] = {
        id: networkPath,
        filename: networkPath,
        loaded: true,
        exports: {
            getUserState: () => ({ gid: SELF_GID, name: '测试号' }),
            sendMsgAsync: async (service, method, body) => {
                calls.push({ service, method, body });
                if (method === 'GetMsgBoardProfile') {
                    return { body: encode('MsgBoardProfileResponse', { profile: state.profile }) };
                }
                if (method === 'GetMessageList') {
                    return {
                        body: encode('MsgBoardListResponse', {
                            messages: state.messages,
                            has_more: state.hasMore,
                            profile: state.profile,
                        }),
                    };
                }
                if (method === 'PostMessage') {
                    const request = types.MsgBoardPostMessageRequest.decode(body);
                    return {
                        body: encode('MsgBoardPostMessageResponse', {
                            message: messageRow({ id: 'msg_10001_new', content: request.content, author_gid: SELF_GID, author_name: '测试号' }),
                        }),
                    };
                }
                if (method === 'PostReply') {
                    const request = types.MsgBoardPostReplyRequest.decode(body);
                    return {
                        body: encode('MsgBoardPostReplyResponse', {
                            reply: replyRow({ id: 'rpy_10001_new', content: request.content, reply_to_reply_id: request.reply_to_id }),
                        }),
                    };
                }
                if (method === 'LikeEntry') {
                    const request = types.MsgBoardLikeEntryRequest.decode(body);
                    return { body: encode('MsgBoardLikeEntryResponse', { like_count: request.is_like ? 3 : 1, is_liked: request.is_like }) };
                }
                if (method === 'DeleteEntry' || method === 'PinEntry') {
                    if (method === 'PinEntry') {
                        const request = types.MsgBoardPinEntryRequest.decode(body);
                        return { body: encode('MsgBoardPinEntryResponse', { message: messageRow({ pinned_time: request.pinned ? 1798000400 : 0 }) }) };
                    }
                    return { body: encode('MsgBoardDeleteEntryResponse', {}) };
                }
                throw new Error('unexpected method ' + method);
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

test('留言板快照：资料、留言、回复、置顶与亲密关系映射正确', async () => {
    const h = harness();
    try {
        const snapshot = await h.service.getMsgBoardSnapshot({});
        assert.equal(snapshot.ownerGid, '10001');
        assert.equal(snapshot.selfGid, '10001');
        assert.equal(snapshot.isSelf, true);
        assert.equal(snapshot.hasMore, true);
        assert.equal(snapshot.profile.welcomeMessage, '欢迎留言');
        assert.equal(snapshot.profile.welcomeRecord.entryId, 'welcome_10001_1798000000');
        assert.equal(snapshot.profile.messageUnreadCount, 1);
        const message = snapshot.messages[0];
        assert.equal(message.id, MESSAGE_ID);
        assert.equal(message.authorGid, '20002');
        assert.equal(message.pinnedTime, 1798000100);
        assert.equal(message.replyCount, 1);
        assert.equal(message.intimacyRelation.level, 3);
        assert.equal(message.replies[0].id, REPLY_ID);
        assert.equal(message.replies[0].replyToName, '访客');
        assert.equal(typeof message.createTime, 'number');
        const profileCall = h.calls[0];
        const listCall = h.calls[1];
        assert.equal(profileCall.service, 'msgboardpb.MsgBoardService');
        assert.equal(profileCall.method, 'GetMsgBoardProfile');
        assert.equal(types.MsgBoardProfileRequest.decode(profileCall.body).owner_gid.toString(), '10001');
        assert.equal(listCall.method, 'GetMessageList');
        const listRequest = types.MsgBoardListRequest.decode(listCall.body);
        assert.equal(listRequest.gid.toString(), '10001');
        assert.equal(listRequest.page, 1);
        assert.equal(listRequest.page_size, 50);
    } finally {
        h.restore();
    }
});

test('留言板写操作：发布留言、回复、点赞、删除、置顶的请求字段正确', async () => {
    const h = harness();
    try {
        await h.service.operateMsgBoard('post', { content: ' 测试留言 ' });
        const postCall = h.calls.find(call => call.method === 'PostMessage');
        const post = types.MsgBoardPostMessageRequest.decode(postCall.body);
        assert.equal(post.owner_gid.toString(), '10001');
        assert.equal(post.author_gid.toString(), '10001');
        assert.equal(post.content, '测试留言');
        assert.equal(post.visibility, 1);
        assert.equal(h.calls[0].service, 'msgboardpb.MsgBoardService');

        await h.service.operateMsgBoard('reply', { parentId: MESSAGE_ID, content: '回复一' });
        await h.service.operateMsgBoard('reply', { parentId: MESSAGE_ID, content: '回复二', replyToId: REPLY_ID });
        const replyCalls = h.calls.filter(call => call.method === 'PostReply');
        const replyOne = types.MsgBoardPostReplyRequest.decode(replyCalls[0].body);
        assert.equal(replyOne.parent_id, MESSAGE_ID);
        assert.equal(replyOne.author_gid.toString(), '10001');
        assert.equal(replyOne.content, '回复一');
        assert.equal(replyOne.reply_to_id, '');
        const replyTwo = types.MsgBoardPostReplyRequest.decode(replyCalls[1].body);
        assert.equal(replyTwo.reply_to_id, REPLY_ID);

        await h.service.operateMsgBoard('like', { entryId: MESSAGE_ID, isLike: true });
        await h.service.operateMsgBoard('like', { entryId: REPLY_ID, isLike: false });
        const likeCalls = h.calls.filter(call => call.method === 'LikeEntry');
        const likeMessage = types.MsgBoardLikeEntryRequest.decode(likeCalls[0].body);
        assert.equal(likeMessage.entry_id, MESSAGE_ID);
        assert.equal(likeMessage.is_like, true);
        assert.equal(likeMessage.entry_type, 1);
        const likeReply = types.MsgBoardLikeEntryRequest.decode(likeCalls[1].body);
        assert.equal(likeReply.entry_id, REPLY_ID);
        assert.equal(likeReply.is_like, false);
        assert.equal(likeReply.entry_type, 3);

        await h.service.operateMsgBoard('delete', { entryId: REPLY_ID });
        const deleteCall = h.calls.find(call => call.method === 'DeleteEntry');
        assert.equal(types.MsgBoardDeleteEntryRequest.decode(deleteCall.body).entry_id, REPLY_ID);

        await h.service.operateMsgBoard('pin', { entryId: MESSAGE_ID, pinned: true });
        await h.service.operateMsgBoard('pin', { entryId: MESSAGE_ID, pinned: false });
        const pinCalls = h.calls.filter(call => call.method === 'PinEntry');
        assert.equal(types.MsgBoardPinEntryRequest.decode(pinCalls[0].body).pinned, true);
        assert.equal(types.MsgBoardPinEntryRequest.decode(pinCalls[1].body).pinned, false);
    } finally {
        h.restore();
    }
});

test('留言板写操作：非法内容/状态不发请求', async () => {
    const h = harness();
    try {
        await assert.rejects(() => h.service.operateMsgBoard('post', { content: '   ' }), /不能为空/);
        await assert.rejects(() => h.service.operateMsgBoard('like', { entryId: MESSAGE_ID, isLike: true, entryType: 2 }), /条目类型无效/);
        await assert.rejects(() => h.service.operateMsgBoard('pin', { entryId: MESSAGE_ID, pinned: 'yes' }), /置顶状态/);
        await assert.rejects(() => h.service.operateMsgBoard('nope', {}), /未知的留言板操作/);
        assert.equal(h.calls.length, 0);
    } finally {
        h.restore();
    }
});

test('留言板资料读取失败时仍返回留言列表（回退列表内 profile）', async () => {
    const h = harness();
    try {
        // 让 profile 请求失败：临时替换 sendMsgAsync 行为
        const networkPath = require.resolve('../dist/utils/network');
        const original = require.cache[networkPath].exports.sendMsgAsync;
        require.cache[networkPath].exports.sendMsgAsync = async (service, method, body) => {
            if (method === 'GetMsgBoardProfile') throw new Error('profile failed');
            return original(service, method, body);
        };
        const snapshot = await h.service.getMsgBoardSnapshot({ page: 2, pageSize: 10 });
        assert.equal(snapshot.page, 2);
        assert.equal(snapshot.pageSize, 10);
        assert.equal(snapshot.profile.welcomeMessage, '欢迎留言');
        assert.equal(snapshot.messages.length, 1);
    } finally {
        h.restore();
    }
});
