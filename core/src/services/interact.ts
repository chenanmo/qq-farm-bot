export {};
const { getFruitName, getPlantByFruitId, getPlantById, getPlantName, getItemById } = require('../config/gameConfig');
const { sendMsgAsync, GatewayError, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { logWarn, toNum, toTimeSec } = require('../utils/utils');

const RPC_CANDIDATES: Array<[string, string]> = [
    ['gamepb.interactpb.InteractService', 'InteractRecords'],
    ['gamepb.interactpb.InteractService', 'GetInteractRecords'],
    ['gamepb.interactpb.VisitorService', 'InteractRecords'],
    ['gamepb.interactpb.VisitorService', 'GetInteractRecords'],
];
let preferredRpcCandidate: [string, string] | null = null;
const interactRecordRequests: Partial<Record<string, Promise<any[]>>> = {};
// 1.19 动态场景动作：2=牧场、3=餐厅；1=农场沿用旧标签。
const SCENE_ACTION_LABELS: Record<number, Record<number, string>> = {
    2: { 3: '使坏', 9: '照顾', 11: '牧场互动', 13: '偷取产物' },
    3: { 100: '餐厅互动', 102: '蹭饭', 103: '打扫' },
};

function currentGlobalSceneId(): number {
    try {
        return Number(getUserState()?.globalSceneId) || 1;
    } catch {
        return 1;
    }
}

const ACTION_LABELS: Record<number, string> = {
    1: '偷取作物',
    2: '帮忙',
    3: '捣乱',
};

function getActionLabel(actionType: number, sceneId: number = 1): string {
    return SCENE_ACTION_LABELS[sceneId]?.[actionType] || ACTION_LABELS[actionType] || '互动';
}

function buildActionDetail(record: any): string {
    const count: number = Number(record.cropCount) || 0;
    const times: number = Number(record.times) || 0;
    const landId: number = Number(record.landId) || 0;
    const parts: string[] = [];

    if (record.actionType === 1) {
        if (record.cropName && count > 0) parts.push(`偷取 ${record.cropName} × ${count}`);
        else if (record.cropName) parts.push(`偷取 ${record.cropName}`);
        else if (count > 0) parts.push(`偷取作物 × ${count}`);
        else parts.push('偷取作物');
    } else if (record.actionType === 2) {
        parts.push(times > 1 ? `帮忙 ${times} 次` : '帮忙');
    } else if (record.actionType === 3) {
        parts.push(times > 1 ? `捣乱 ${times} 次` : '捣乱');
    } else {
        parts.push(times > 1 ? `互动 ${times} 次` : '互动');
    }

    if (landId > 0) parts.push(`地块 ${landId}`);
    return parts.join(' · ');
}

async function fetchInteractReply(priority: 'low' | 'normal' = 'normal', sceneId?: number): Promise<any> {
    if (!types.InteractRecordsRequest || !types.InteractRecordsReply) {
        throw new Error('访客记录 proto 未加载');
    }

    const body: Uint8Array = types.InteractRecordsRequest.encode(
        types.InteractRecordsRequest.create({ global_scene_id: Number.isInteger(Number(sceneId)) && Number(sceneId) > 0 ? Number(sceneId) : currentGlobalSceneId() }),
    ).finish();
    const errors: string[] = [];
    let lastGatewayError: any = null;

    const candidates = preferredRpcCandidate
        ? [preferredRpcCandidate, ...RPC_CANDIDATES.filter(candidate => candidate !== preferredRpcCandidate)]
        : RPC_CANDIDATES;
    for (const candidate of candidates) {
        const [serviceName, methodName] = candidate;
        try {
            const { body: replyBody } = await sendMsgAsync(serviceName, methodName, body, { timeoutMs: 2500, priority });
            preferredRpcCandidate = candidate;
            return types.InteractRecordsReply.decode(replyBody);
        } catch (error: any) {
            const message: string = error && error.message ? error.message : String(error || 'unknown');
            errors.push(`${serviceName}.${methodName}: ${message}`);
            if (error instanceof GatewayError || error?.name === 'GatewayError' || typeof error?.errorMessage === 'string') {
                lastGatewayError = error;
            }
            // 只有服务端明确拒绝当前 RPC 名称时才探测下一个候选；超时/断线不再连续制造请求。
            if (!error || error.name !== 'GatewayError') throw error;
        }
    }

    logWarn('好友', `访客记录接口调用失败: ${errors.join(' | ')}`, {
        module: 'friend',
        event: 'interact_records',
        result: 'error',
    });
    if (lastGatewayError) throw lastGatewayError;
    throw new Error('访客记录接口调用失败，请确认服务名和方法名是否与当前版本一致');
}

function resolveCropName(cropId: number): string {
    const id: number = Number(cropId) || 0;
    if (id <= 0) return '';
    if (getPlantById(id)) return getPlantName(id);
    if (getPlantByFruitId(id)) return getFruitName(id);
    return '';
}

function normalizeInteractRecord(record: any, index: number): any {
    const actionType: number = toNum(record && record.action_type);
    const visitorGid: number = toNum(record && record.visitor_gid);
    const cropId: number = toNum(record && record.crop_id);
    const cropCount: number = toNum(record && record.crop_count);
    const times: number = toNum(record && record.times);
    const level: number = toNum(record && record.level);
    const fromType: number = toNum(record && record.from_type);
    const serverTimeSec: number = toTimeSec(record && record.server_time);
    const extra: any = (record && record.extra) || {};
    const landId: number = toNum(extra.land_id);
    const flag1: number = toNum(extra.flag1);
    const flag2: number = toNum(extra.flag2);
    const cropName: string = resolveCropName(cropId);
    const nick: string = String((record && record.nick) || '').trim() || `GID:${visitorGid}`;
    const avatarUrl: string = String((record && record.avatar_url) || '').trim();

    const normalized: any = {
        key: `${serverTimeSec || 0}-${visitorGid || 0}-${actionType || 0}-${index}`,
        serverTimeSec,
        serverTimeMs: serverTimeSec > 0 ? serverTimeSec * 1000 : 0,
        actionType,
        actionLabel: getActionLabel(actionType),
        visitorGid,
        nick,
        avatarUrl,
        cropId,
        cropName,
        cropCount,
        times,
        fromType,
        level,
        landId,
        flag1,
        flag2,
    };

    normalized.actionDetail = buildActionDetail(normalized);
    return normalized;
}

function resolveItemName(itemId: number): string {
    const id = Number(itemId) || 0;
    if (id <= 0) return '';
    try { return String(getItemById(id)?.name || ''); } catch { return ''; }
}

function resolveDishName(dishId: number): string {
    const id = Number(dishId) || 0;
    if (id <= 0) return '';
    try { return String(require('./restaurant/model').dishName(id) || ''); } catch { return ''; }
}

function buildV2Detail(record: any, actionLabel: string, sceneId: number): { text: string, itemId: number, itemCount: number } {
    const detail = record?.detail || {};
    const kind = Number(detail?.kind?.value ?? 0);
    const product = detail?.product;
    const action = detail?.action;
    const dish = detail?.dish;
    if (product) {
        const name = resolveItemName(Number(product.item_id)) || '产物';
        const count = Number(product.count) || 0;
        return { text: count > 0 ? `${name} ×${count}` : name, itemId: Number(product.item_id) || 0, itemCount: count };
    }
    if (dish) {
        const name = resolveDishName(Number(dish.dish_id)) || `菜品 ${Number(dish.dish_id) || 0}`;
        const count = Number(dish.count) || 0;
        return { text: `${actionLabel} ${name}${count > 1 ? ` ×${count}` : ''}`, itemId: Number(dish.dish_id) || 0, itemCount: count };
    }
    if (action) {
        const name = resolveItemName(Number(action.item_id)) || '互动道具';
        const count = Number(action.count) || 0;
        return { text: count > 0 ? `${name} ×${count}` : name, itemId: Number(action.item_id) || 0, itemCount: count };
    }
    return { text: kind > 0 ? actionLabel : actionLabel, itemId: 0, itemCount: 0 };
}

function normalizeInteractRecordV2(record: any, profiles: Map<number, any>, sceneId: number, index: number): any {
    const actionType = toNum(record?.action_type);
    const actorGid = toNum(record?.actor_gid);
    const nick = String(profiles.get(actorGid)?.name || '').trim() || `GID:${actorGid}`;
    const serverTimeSec = toNum(record?.server_time);
    const actionLabel = getActionLabel(actionType, sceneId);
    const detail = buildV2Detail(record, actionLabel, sceneId);
    const normalized: any = {
        key: `${serverTimeSec || 0}-${actorGid || 0}-${actionType || 0}-${index}`,
        serverTimeSec,
        serverTimeMs: serverTimeSec > 0 ? serverTimeSec * 1000 : 0,
        actionType,
        actionLabel,
        actionDetail: detail.text,
        visitorGid: actorGid,
        nick,
        avatarUrl: '',
        cropId: 0,
        cropName: '',
        cropCount: detail.itemCount,
        times: 1,
        fromType: 0,
        level: toNum(profiles.get(actorGid)?.level),
        landId: 0,
        flag1: 0,
        flag2: 0,
        sceneId,
    };
    return normalized;
}

async function fetchInteractRecords(priority: 'low' | 'normal', sceneId?: number): Promise<any[]> {
    const reply: any = await fetchInteractReply(priority, sceneId);
    const scene = Number.isInteger(Number(sceneId)) && Number(sceneId) > 0 ? Number(sceneId) : currentGlobalSceneId();
    const legacy: any[] = Array.isArray(reply && reply.records) ? reply.records : [];
    const normalized = legacy.map((record: any, index: number) => normalizeInteractRecord(record, index));
    const profiles = new Map<number, any>();
    for (const entry of (Array.isArray(reply?.profiles) ? reply.profiles : [])) {
        const gid = toNum(entry?.gid) || toNum(entry?.profile?.gid);
        if (gid) profiles.set(gid, entry?.profile || {});
    }
    const v2 = (Array.isArray(reply?.records_v2) ? reply.records_v2 : [])
        .map((record: any, index: number) => normalizeInteractRecordV2(record, profiles, scene, index));
    return [...normalized, ...v2]
        .sort((a: any, b: any) => (b.serverTimeSec - a.serverTimeSec) || (b.visitorGid - a.visitorGid) || (b.actionType - a.actionType));
}

async function getInteractRecords(priority: 'low' | 'normal' = 'normal', sceneId?: number): Promise<any[]> {
    const scene = Number.isInteger(Number(sceneId)) && Number(sceneId) > 0 ? Number(sceneId) : currentGlobalSceneId();
    const key = `${priority}:${scene}`;
    if (priority === 'low' && interactRecordRequests[`normal:${scene}`]) return interactRecordRequests[`normal:${scene}`];
    const current = interactRecordRequests[key];
    if (current) return current;

    const request = fetchInteractRecords(priority, scene);
    interactRecordRequests[key] = request;
    try {
        return await request;
    } finally {
        if (interactRecordRequests[key] === request) delete interactRecordRequests[key];
    }
}

async function getInteractInfo(): Promise<any> {
    const body: Uint8Array = types.GetInteractInfoRequest.encode(
        types.GetInteractInfoRequest.create({ global_scene_id: currentGlobalSceneId() }),
    ).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.interactpb.InteractService', 'GetInteractInfo', body);
    return types.GetInteractInfoReply.decode(replyBody);
}

async function getInteractSummary(): Promise<any> {
    const body: Uint8Array = types.GetInteractSummaryRequest.encode(
        types.GetInteractSummaryRequest.create({ global_scene_id: currentGlobalSceneId() }),
    ).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.interactpb.InteractService', 'GetInteractSummary', body);
    return types.GetInteractSummaryReply.decode(replyBody);
}

module.exports = {
    getInteractRecords,
    getInteractInfo,
    getInteractSummary,
};
