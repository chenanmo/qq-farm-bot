export {};

/**
 * 留言板服务（gamepb.msgboardpb / msgboardpb.MsgBoardService）。
 *
 * 协议来源：官方 1.18.3.29 客户端源码 + 2026-12-25 操作抓包：
 * - 读：GetMsgBoardProfile + GetMessageList；
 * - 写：PostMessage / PostReply / LikeEntry / DeleteEntry / PinEntry。
 * 抓包确认 RPC service_name 为 `msgboardpb.MsgBoardService`（不是 gamepb.msgboardpb）。
 * 写操作成功后重新读一次快照返回给前端；刷新失败不把写操作判成失败。
 */

interface RpcSpec {
    request: string;
    response: string;
}

const RPC_SPECS: Record<string, RpcSpec> = {
    GetMsgBoardProfile: { request: 'MsgBoardProfileRequest', response: 'MsgBoardProfileResponse' },
    GetMessageList: { request: 'MsgBoardListRequest', response: 'MsgBoardListResponse' },
    PostMessage: { request: 'MsgBoardPostMessageRequest', response: 'MsgBoardPostMessageResponse' },
    PostReply: { request: 'MsgBoardPostReplyRequest', response: 'MsgBoardPostReplyResponse' },
    LikeEntry: { request: 'MsgBoardLikeEntryRequest', response: 'MsgBoardLikeEntryResponse' },
    DeleteEntry: { request: 'MsgBoardDeleteEntryRequest', response: 'MsgBoardDeleteEntryResponse' },
    PinEntry: { request: 'MsgBoardPinEntryRequest', response: 'MsgBoardPinEntryResponse' },
};

const MSG_BOARD_SERVICE = 'msgboardpb.MsgBoardService';
const MAX_CONTENT_LENGTH = 500;
const ENTRY_TYPE_MESSAGE = 1;
const ENTRY_TYPE_REPLY = 3;

let mutationTail: Promise<void> = Promise.resolve();

function number(value: any, fallback: number = 0): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function text(value: any): string {
    return value == null ? '' : String(value);
}

function selfGid(): number {
    const { getUserState } = require('../utils/network');
    let state: any = null;
    try {
        state = typeof getUserState === 'function' ? getUserState() : null;
    } catch {
        state = null;
    }
    const gid = number(state?.gid, 0);
    if (!Number.isSafeInteger(gid) || gid <= 0) throw new Error('无法确定账号 GID');
    return gid;
}

function normalizeGid(value: any, fallback?: number): number {
    const raw = value === undefined || value === null || value === '' ? fallback : Number(value);
    if (!Number.isSafeInteger(raw) || Number(raw) <= 0) throw new Error('留言板 GID 无效');
    return Number(raw);
}

function normalizeContent(value: any): string {
    const content = text(value).trim();
    if (!content) throw new Error('留言内容不能为空');
    if ([...content].length > MAX_CONTENT_LENGTH) throw new Error(`留言内容不能超过 ${MAX_CONTENT_LENGTH} 字`);
    return content;
}

function entryTypeFor(entryId: string, value?: any): number {
    if (value !== undefined && value !== null && value !== '') {
        const type = Number(value);
        if (type !== ENTRY_TYPE_MESSAGE && type !== ENTRY_TYPE_REPLY) throw new Error('留言条目类型无效');
        return type;
    }
    return entryId.startsWith('rpy_') ? ENTRY_TYPE_REPLY : ENTRY_TYPE_MESSAGE;
}

function rpc(method: string, payload: any): Promise<any> {
    const spec = RPC_SPECS[method];
    if (!spec) throw new Error(`未知的留言板方法: ${method}`);
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const requestType = types[spec.request];
    const responseType = types[spec.response];
    if (!requestType || !responseType) throw new Error(`留言板 proto 未加载: ${method}`);
    const body = requestType.encode(requestType.fromObject(payload)).finish();
    return sendMsgAsync(MSG_BOARD_SERVICE, method, body).then((reply: any) => responseType.decode(reply.body));
}

function plainWelcomeRecord(raw: any): any {
    if (!raw) return null;
    return {
        content: text(raw.content),
        updatedTime: number(raw.updated_time),
        entryId: text(raw.entry_id),
        likeCount: number(raw.like_count),
        isLiked: raw.is_liked === true,
    };
}

function normalizeProfile(raw: any): any {
    if (!raw) return null;
    return {
        welcomeMessage: text(raw.welcome_message),
        welcomeUpdatedTime: number(raw.welcome_updated_time),
        welcomeRecord: plainWelcomeRecord(raw.welcome_record),
        closed: raw.msgboard_closed === true,
        messageUnreadCount: number(raw.message_unread_count),
        notificationUnreadCount: number(raw.notification_unread_count),
        subscribeTemplateId: text(raw.subscribe_template_id),
        lastAuthSetTime: number(raw.last_auth_set_time),
        qqSubscribeJumpUrl: text(raw.qq_subscribe_jump_url),
        welcomeJustUpdated: raw.welcome_just_updated === true,
    };
}

function normalizeReply(raw: any): any {
    if (!raw) return null;
    return {
        id: text(raw.id),
        gid: text(raw.gid),
        authorGid: text(raw.author_gid),
        authorName: text(raw.author_name),
        authorAvatar: text(raw.author_avatar),
        content: text(raw.content),
        createTime: number(raw.create_time),
        likeCount: number(raw.like_count),
        isLiked: raw.is_liked === true,
        authorLevel: number(raw.author_level),
        replyToGid: text(raw.reply_to_gid),
        replyToName: text(raw.reply_to_name),
        parentId: text(raw.parent_id),
        replyToReplyId: text(raw.reply_to_reply_id),
    };
}

function normalizeIntimacy(raw: any): any {
    if (!raw) return null;
    return {
        relationType: number(raw.relation_type),
        level: number(raw.level),
        intimacy: number(raw.intimacy),
    };
}

function normalizeMessage(raw: any): any {
    if (!raw) return null;
    const replies = (Array.isArray(raw.replies) ? raw.replies : []).map(normalizeReply).filter(Boolean);
    return {
        id: text(raw.id),
        gid: text(raw.gid),
        authorGid: text(raw.author_gid),
        authorName: text(raw.author_name),
        authorAvatar: text(raw.author_avatar),
        content: text(raw.content),
        createTime: number(raw.create_time),
        likeCount: number(raw.like_count),
        isLiked: raw.is_liked === true,
        authorLevel: number(raw.author_level),
        visibility: number(raw.visibility),
        authorAvatarFrameId: text(raw.author_avatar_frame_id),
        authorAvatarFrameType: number(raw.author_avatar_frame_type),
        pinnedTime: number(raw.pinned_time),
        replyCount: raw.reply_count === undefined || raw.reply_count === null ? replies.length : number(raw.reply_count),
        intimacyRelation: normalizeIntimacy(raw.intimacy_relation),
        replies,
    };
}

function normalizeResult(method: string, raw: any): any {
    if (!raw) return null;
    if (method === 'PostMessage' || method === 'PinEntry') return { message: normalizeMessage(raw.message) };
    if (method === 'PostReply') return { reply: normalizeReply(raw.reply) };
    if (method === 'LikeEntry') return { likeCount: number(raw.like_count), isLiked: raw.is_liked === true };
    if (method === 'DeleteEntry') return {};
    if (method === 'SetMsgBoardProfile') return { profile: normalizeProfile(raw.profile) };
    return null;
}

async function getMsgBoardSnapshot(options: any = {}): Promise<any> {
    const self = selfGid();
    const ownerGid = normalizeGid(options?.ownerGid, self);
    const page = Math.max(1, Math.floor(number(options?.page, 1)));
    const pageSize = Math.min(50, Math.max(1, Math.floor(number(options?.pageSize, 50))));

    // 官方客户端先读资料再读列表；资料失败不阻塞列表，列表回包也带 profile。
    let profile: any = null;
    try {
        const profileReply = await rpc('GetMsgBoardProfile', { owner_gid: ownerGid });
        profile = profileReply?.profile || null;
    } catch {
        profile = null;
    }
    const list = await rpc('GetMessageList', { gid: ownerGid, page, page_size: pageSize });
    if (!profile) profile = list?.profile || null;

    return {
        ownerGid: String(ownerGid),
        selfGid: String(self),
        isSelf: ownerGid === self,
        page,
        pageSize,
        hasMore: list?.has_more === true,
        profile: normalizeProfile(profile),
        messages: (Array.isArray(list?.messages) ? list.messages : []).map(normalizeMessage).filter(Boolean),
    };
}

function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationTail.then(operation, operation);
    mutationTail = result.then(() => undefined, () => undefined);
    return result;
}

async function operateMsgBoard(action: string, input: any = {}): Promise<any> {
    const act = String(action || '');
    return serializeMutation(async () => {
        const self = selfGid();
        const ownerForSnapshot = normalizeGid(input?.ownerGid, self);
        let method = '';
        let payload: any = null;
        let snapshotOwner = ownerForSnapshot;

        if (act === 'post') {
            const content = normalizeContent(input?.content);
            const visibility = input?.visibility === undefined || input?.visibility === null ? 1 : Number(input.visibility);
            if (!Number.isInteger(visibility) || visibility <= 0) throw new Error('留言可见性无效');
            method = 'PostMessage';
            payload = { owner_gid: ownerForSnapshot, author_gid: self, content, visibility };
            snapshotOwner = ownerForSnapshot;
        } else if (act === 'reply') {
            const parentId = text(input?.parentId).trim();
            if (!parentId) throw new Error('缺少留言编号');
            const replyToId = text(input?.replyToId).trim();
            const content = normalizeContent(input?.content);
            method = 'PostReply';
            payload = { parent_id: parentId, author_gid: self, content, reply_to_id: replyToId };
        } else if (act === 'like') {
            const entryId = text(input?.entryId).trim();
            if (!entryId) throw new Error('缺少留言条目编号');
            if (typeof input?.isLike !== 'boolean') throw new Error('缺少点赞状态');
            method = 'LikeEntry';
            payload = { entry_id: entryId, is_like: input.isLike, entry_type: entryTypeFor(entryId, input?.entryType) };
        } else if (act === 'delete') {
            const entryId = text(input?.entryId).trim();
            if (!entryId) throw new Error('缺少留言条目编号');
            method = 'DeleteEntry';
            payload = { entry_id: entryId };
        } else if (act === 'setProfile' || act === 'setWelcome') {
            const content = normalizeContent(input?.content ?? input?.welcomeMessage);
            method = 'SetMsgBoardProfile';
            payload = { owner_gid: self, welcome_message: content };
            snapshotOwner = self;
        } else if (act === 'pin') {
            const entryId = text(input?.entryId).trim();
            if (!entryId) throw new Error('缺少留言条目编号');
            if (typeof input?.pinned !== 'boolean') throw new Error('缺少置顶状态');
            method = 'PinEntry';
            payload = { entry_id: entryId, pinned: input.pinned };
        } else {
            throw new Error('未知的留言板操作');
        }

        const rawResult = await rpc(method, payload);
        let snapshot: any = null;
        try {
            snapshot = await getMsgBoardSnapshot({ ownerGid: snapshotOwner });
        } catch {
            snapshot = null;
        }
        return { snapshot, result: normalizeResult(method, rawResult) };
    });
}

module.exports = {
    getMsgBoardSnapshot,
    operateMsgBoard,
    normalizeProfile,
    normalizeMessage,
    normalizeReply,
    normalizeResult,
};
