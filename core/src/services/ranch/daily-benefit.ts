export {};

const { rpc, inScene } = require('./transport');
const { quantity, itemDto, signature, error } = require('./model');
const reservations = require('./operation-state');
const { getItemById } = require('../../config/gameConfig');

const GOODS_ID = '2001';
// 牧场商城有两个槽位：6=礼包商城、7=特惠商城。每日福利历史上在 6，
// 但服务端改过商品和槽位；读取时两个槽位都看，优先非手动打开的标准列表。
const SLOT_TYPES: number[] = [6, 7];
const SOURCES: Array<{ slotType: number, isManualOpen: boolean }> = SLOT_TYPES.flatMap(
    slotType => [false, true].map(isManualOpen => ({ slotType, isManualOpen })),
);
let cached: any = null;
const dateKey = () => require('./daily-share').getState().dateKey;

function isZeroPrice(good: any): boolean {
    return BigInt(quantity(good?.price?.count ?? 0)) === 0n;
}

/** 每日福利候选：免费、每日限购 1 次、当前可买、有奖励。 */
function isDailyBenefitCandidate(good: any): boolean {
    if (!good || good.is_free !== true || !isZeroPrice(good)) return false;
    const limit = good.purchase_limit;
    if (!limit || limit.limit_type !== 1 || quantity(limit.limit_count) !== '1') return false;
    if (!good.is_available || good.is_owned || good.ad_only || good.share?.share_only) return false;
    return Array.isArray(good.reward_items) && good.reward_items.length > 0;
}

function isFertilizerReward(item: any): boolean {
    const id = Number(quantity(item?.id));
    if (id >= 80001 && id <= 80099) return true;
    return String(getItemById(id)?.interaction_type || '') === 'fertilizer';
}

/**
 * 在无法找到历史 goods_id=2001 时，从列表里识别每日免费福利。
 * 优先奖励里含化肥的商品，其次取第一个满足免费/每日限购 1 的商品。
 */
function selectDailyBenefitGood(list: any[]): any {
    const candidates = (Array.isArray(list) ? list : []).filter(isDailyBenefitCandidate);
    if (candidates.length === 0) return null;
    const exact = candidates.find((entry: any) => quantity(entry.goods_id) === GOODS_ID);
    if (exact) return exact;
    const fertilizer = candidates.find((entry: any) => (entry.reward_items || []).some(isFertilizerReward));
    return fertilizer || candidates[0];
}

function describeUnavailable(good: any, attempts: any[]): string {
    if (good) {
        if (good.is_free !== true) return `商品「${good.name || GOODS_ID}」非免费(is_free=false)`;
        if (!isZeroPrice(good)) return `商品「${good.name || GOODS_ID}」价格非0`;
        const limit = good.purchase_limit;
        if (!limit || limit.limit_type !== 1 || quantity(limit.limit_count) !== '1') {
            return `商品「${good.name || GOODS_ID}」限购类型异常(limit_type=${limit?.limit_type}, limit_count=${quantity(limit?.limit_count)})`;
        }
        if (!good.is_available) return `商品「${good.name || GOODS_ID}」当前不可购(is_available=false)`;
        if (good.is_owned) return `商品「${good.name || GOODS_ID}」已拥有(is_owned=true)`;
        if (good.ad_only) return `商品「${good.name || GOODS_ID}」仅看广告领取(ad_only=true)`;
        if (good.share?.share_only) return `商品「${good.name || GOODS_ID}」仅分享领取(share_only=true)`;
        if (!(good.reward_items || []).length) return `商品「${good.name || GOODS_ID}」奖励列表为空`;
        return '福利不可领（原因未归类，建议刷新核对）';
    }
    const checked = attempts.map((attempt: any) => {
        const list: any[] = Array.isArray(attempt.list) ? attempt.list : [];
        const ids = list.slice(0, 8).map((entry: any) => quantity(entry.goods_id)).filter(Boolean).join(',');
        return `slot${attempt.slotType}${attempt.isManualOpen ? '手动' : '自动'}（${list.length} 个商品${ids ? `：${ids}` : ''}）`;
    }).join('；');
    return `牧场商城未找到 goods_id=${GOODS_ID} 或可识别的每日免费福利；已检查：${checked || '无返回'}`;
}

async function read(): Promise<any> {
    const todayKey: string = dateKey();
    // 上次成功识别的槽位/参数优先复用，避免每次 6 次复查都按 4 种组合轮询。
    const preferred: Array<{ slotType: number, isManualOpen: boolean }> = cached?.dateKey === todayKey && cached.slotType
        ? [{ slotType: Number(cached.slotType), isManualOpen: !!cached.isManualOpen }]
        : [];
    const sources = [
        ...preferred,
        ...SOURCES.filter(source => !preferred.some(item => item.slotType === source.slotType && item.isManualOpen === source.isManualOpen)),
    ];

    const attempts: any[] = [];
    let exact: any = null;
    let exactSource: { slotType: number, isManualOpen: boolean } | null = null;
    let fallback: any = null;
    let fallbackSource: { slotType: number, isManualOpen: boolean } | null = null;

    for (const source of sources) {
        let reply: any;
        try {
            reply = await rpc('canShop', { slot_type: source.slotType, is_manual_open: source.isManualOpen, global_scene_id: 2 });
        } catch (e: any) {
            attempts.push({ ...source, list: [], error: String(e?.message || e) });
            continue;
        }
        const list: any[] = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
        attempts.push({ ...source, list });
        const found = list.find((entry: any) => quantity(entry.goods_id) === GOODS_ID);
        if (found) {
            exact = found;
            exactSource = source;
            break;
        }
        if (!fallback) {
            const candidate = selectDailyBenefitGood(list);
            if (candidate) {
                fallback = candidate;
                fallbackSource = source;
            }
        }
    }

    const good: any = exact || fallback;
    const source = exact ? exactSource : fallbackSource;
    const limit = good?.purchase_limit;
    const claimed = !!limit && limit.limit_type === 1 && quantity(limit.limit_count) === '1'
        && BigInt(quantity(limit.bought_count)) >= 1n;
    const available = !!good && isDailyBenefitCandidate(good) && !claimed;
    const goodsId = good ? quantity(good.goods_id) : GOODS_ID;

    cached = {
        dateKey: todayKey,
        claimed,
        available,
        hasGift: !!good,
        goodsId,
        slotType: source?.slotType || 0,
        isManualOpen: !!source?.isManualOpen,
        reason: available ? '' : (claimed ? '今日已领取' : describeUnavailable(good, attempts)),
        rewards: (good?.reward_items || []).map(itemDto),
    };
    return cached;
}

async function claim(): Promise<any> {
    return inScene(() => reservations.forCurrentAccount().withLock(async () => {
        const state = await read();
        if (state.claimed || !state.available) {
            return { skipped: true, claimed: state.claimed, rewards: [], reason: state.reason || '', hasGift: state.hasGift };
        }
        return reservations.forCurrentAccount().spend({ target: `ranch:dailyBenefit:${state.dateKey}`, label: '领取牧场每日福利', costs: [], balances: [] }, async () => {
            const goodsId: string = String(state.goodsId || GOODS_ID);
            const reply = await rpc('buyCan', { goods_id: goodsId, count: 1 }, true);
            if (!reply.success || quantity(reply.goods_id) !== goodsId || signature(reply.reward_items) !== signature(state.rewards)
                || reply.purchase_limit?.limit_type !== 1 || quantity(reply.purchase_limit.bought_count) !== '1') {
                throw error('RANCH_RESULT_UNKNOWN', '每日福利领取回包未能确认，请刷新核对，勿重复提交');
            }
            cached = { ...state, claimed: true, available: false, reason: '' };
            return { skipped: false, claimed: true, rewards: reply.reward_items.map(itemDto) };
        });
    }));
}

function getCachedState(): any {
    return cached?.dateKey === dateKey() ? cached : null;
}

module.exports = { read, claim, getCachedState, isDailyBenefitCandidate, selectDailyBenefitGood };
