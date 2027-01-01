/**
 * 稀有商店自动化：登录后领取当前货架一次，之后在服务端货架刷新时再领取一次。
 *
 * 货架轮次以服务端 nextRefreshTime 为键（当前规律是周一、周五 00:00 刷新；缺失时退回自然日），
 * 状态写在 data/rare-shop-state.json，只记录本轮次已买过的格子。
 * 自动流程不再看广告刷新：手动「看广告刷新」按钮与接口保持不变，需要换货架时在手机端完成。
 */

import type { PushNotification } from '../config/notification-types';

const { getDataFile } = require('../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('./json-db');
const { getSystemDateKey, log, logWarn } = require('../utils/utils');

const RARE_SHOP_STATE_FILE = getDataFile('rare-shop-state.json');
const GOLD_ITEM_ID = 1001;
const DIAMOND_ITEM_ID = 1004;
// 货架刷新后等 30 秒再领，避免踩在刷新瞬间读到旧货架；读失败按 5 分钟重试。
const CYCLE_BUFFER_MS = 30 * 1000;
const CYCLE_RETRY_MS = 5 * 60 * 1000;

const RARE_SHOP_AUTOMATION_KEYS = [
    'rare_shop_auto_refresh',
    'rare_shop_allow_gold',
    'rare_shop_allow_diamond',
    'rare_shop_purchase_notify',
    'rare_shop_execute_time',
    'rare_shop_stagger_minutes',
    'rare_shop_only_missing_illustrated',
] as const;

interface RareShopState {
    date: string;
    cycleKey: string;
    bought: string[];
}

interface RareShopDecision {
    skipped?: 'disabled';
    buyCandidates: any[];
    dateKey: string;
    cycleKey: string;
}

interface TickOptions {
    accountId?: string;
    /** 图鉴已解锁的种子 ID 集合；null / 未提供表示未知，此时不按图鉴过滤。 */
    unlockedIllustratedSeedIds?: Set<number> | null;
    /** 货架轮次键；不传时由 shop.nextRefreshTime（缺失则 dateKey）推导。 */
    cycleKey?: string;
}

interface StateOptions {
    filePath?: string;
    accountId?: string;
}

function emptyState(): RareShopState {
    return { date: '', cycleKey: '', bought: [] };
}

/** nextRefreshTime 秒/毫秒都能兼容，统一返回毫秒；无效返回 0。 */
function toEpochMs(value: unknown): number {
    const next = Number(value) || 0;
    if (next <= 0) return 0;
    return next > 1e12 ? Math.floor(next) : Math.floor(next) * 1000;
}

/** 货架轮次键：优先用服务端 nextRefreshTime（秒或毫秒均可，统一取秒），缺失时退回自然日。 */
function resolveCycleKey(shop: any, dateKey: string): string {
    const next = Number(shop?.nextRefreshTime) || 0;
    if (next > 0) return `next:${Math.floor(next > 1e12 ? next / 1000 : next)}`;
    return `day:${dateKey}`;
}

function slotKey(slot: any): string {
    return `${Math.max(0, Number(slot?.index) || 0)}:${Math.max(0, Number(slot?.reward?.id) || 0)}:${Math.max(0, Number(slot?.price?.count) || 0)}`;
}

function isRareShopAutomationEnabled(automation: any = {}): boolean {
    return automation.rare_shop_auto_refresh === true;
}

function rareShopConfigChanged(prevAuto: any = {}, nextAuto: any = {}): boolean {
    return RARE_SHOP_AUTOMATION_KEYS.some(key => (prevAuto[key] ?? null) !== (nextAuto[key] ?? null));
}

function isCurrencyAllowed(currencyId: number, automation: any = {}): boolean {
    if (currencyId === GOLD_ITEM_ID) return automation.rare_shop_allow_gold !== false;
    if (currencyId === DIAMOND_ITEM_ID) return automation.rare_shop_allow_diamond === true;
    return false;
}

function normalizeState(raw: any, dateKey: string, cycleKey?: string): RareShopState {
    const key = String(cycleKey || `day:${dateKey}`);
    const base = emptyState();
    if (!raw || typeof raw !== 'object') return { ...base, date: dateKey, cycleKey: key };
    // 旧状态只有 date，没有 cycleKey：按自然日兼容，避免升级后误以为本轮次已经领过。
    const sameCycle = raw.cycleKey
        ? raw.cycleKey === key
        : (!key.startsWith('next:') && raw.date === dateKey);
    const bought: string[] = Array.isArray(raw.bought)
        ? (raw.bought as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];
    return {
        date: dateKey,
        cycleKey: key,
        bought: sameCycle ? [...new Set(bought)] : [],
    };
}

/**
 * 纯决策函数：便于单测覆盖「每轮次一次」「币种/图鉴开关」「已买过不再重复买」。
 * 不再有执行时段门槛：登录后与货架刷新后各领一次，由调度器按 nextRefreshTime 安排。
 */
function decideRareShopTick(shop: any, automation: any = {}, state: RareShopState = emptyState(), dateKey: string = getSystemDateKey(), options: TickOptions = {}): RareShopDecision {
    const cycleKey = String(options.cycleKey || resolveCycleKey(shop, dateKey));
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', buyCandidates: [], dateKey, cycleKey };
    const normalized = normalizeState(state, dateKey, cycleKey);
    const bought = new Set(normalized.bought);
    const onlyMissing = automation.rare_shop_only_missing_illustrated === true;
    const unlockedIllustrated = options.unlockedIllustratedSeedIds;
    const buyCandidates = (Array.isArray(shop?.goods) ? shop.goods : []).filter((slot: any) => {
        if (!slot?.available || slot.affordable !== true) return false;
        if (!isCurrencyAllowed(Number(slot?.price?.id) || 0, automation)) return false;
        // 图鉴集合拿不到时（null）不做过滤，避免因为一次读取失败就整轮不买。
        if (onlyMissing && unlockedIllustrated instanceof Set && unlockedIllustrated.has(Math.max(0, Number(slot?.reward?.id) || 0))) return false;
        return !bought.has(slotKey(slot));
    });
    return { buyCandidates, dateKey, cycleKey };
}

/**
 * 下一次领取的等待毫秒数。nextRefreshTime 支持秒/毫秒；有效且在未来时等「刷新 + buffer」，
 * 已过期或缺失时按 retry 重试。
 */
function resolveNextCycleDelayMs(nextRefreshTime: unknown, nowMs: number = Date.now(), options: { bufferMs?: number; retryMs?: number } = {}): number {
    const bufferMs = Math.max(0, Number(options.bufferMs) || 0) || CYCLE_BUFFER_MS;
    const retryMs = Math.max(0, Number(options.retryMs) || 0) || CYCLE_RETRY_MS;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const nextMs = toEpochMs(nextRefreshTime);
    if (!nextMs) return retryMs;
    const delta = nextMs - now;
    if (delta <= 0) return retryMs;
    return Math.max(bufferMs, delta + bufferMs);
}

function readState(options: StateOptions = {}): Record<string, any> {
    const file = options.filePath || RARE_SHOP_STATE_FILE;
    try {
        const raw = readJsonFileStrict(file, () => ({}));
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch {
        return {};
    }
}

function loadAccountState(accountId: string, dateKey: string, options: StateOptions = {}, cycleKey?: string): RareShopState {
    return normalizeState(readState(options)[accountId], dateKey, cycleKey);
}

function saveAccountState(accountId: string, state: RareShopState, options: StateOptions = {}): void {
    const file = options.filePath || RARE_SHOP_STATE_FILE;
    try {
        const all = readState(options);
        all[accountId] = state;
        writeJsonFileAtomic(file, all);
    } catch (error: any) {
        logWarn('商城', `稀有商店自动化状态保存失败: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
    }
}

async function buySlots(slots: any[], buy: (index: number, count: number, expected: any) => Promise<any>, state: RareShopState): Promise<any[]> {
    const bought: any[] = [];
    for (const slot of slots) {
        const index = Math.max(0, Number(slot.index) || 0);
        if (!index) continue;
        // 每次购买 1 颗；自动买整格剩余，余额不够时按余额能买的最大数量买。
        const remaining = Math.max(0, Number(slot.remaining) || 0);
        const unitPrice = Math.max(0, Number(slot.price?.count) || 0);
        const balance = Number(slot.price?.balance);
        const affordable = Number.isFinite(balance) && unitPrice > 0 ? Math.floor(balance / unitPrice) : remaining;
        const count = Math.max(0, Math.min(remaining, affordable, 999));
        if (count <= 0) continue;
        try {
            const result = await buy(index, count, {
                itemId: slot.reward?.id,
                priceId: slot.price?.id,
                price: slot.price?.count,
            });
            state.bought.push(slotKey(slot));
            bought.push({ slot, result });
            log('商城', `稀有商店自动领取：${slot.reward?.name || '稀有种子'} x${count}，花费 ${unitPrice * count} ${slot.price?.name || ''}`, {
                module: 'shop', event: '稀有商店自动领取', result: 'success',
                itemId: Number(slot.reward?.id) || 0, currencyId: Number(slot.price?.id) || 0,
            });
        } catch (error: any) {
            logWarn('商城', `稀有商店自动领取失败: ${error.message}`, {
                module: 'shop', event: '稀有商店自动领取', result: 'error', itemId: Number(slot.reward?.id) || 0,
            });
        }
    }
    return bought;
}

const RARE_SHOP_NOT_OPEN_CODE = 1004015;
const notOpenLoggedDay = new Map<string, string>();

function isRareShopNotOpenError(error: any): boolean {
    return Number(error?.code) === RARE_SHOP_NOT_OPEN_CODE
        || /\bcode=1004015\b/.test(String(error?.message || error || ''));
}

/** 读取「哪些种子图鉴已解锁」；读取失败返回 null，让调用方跳过图鉴过滤。 */
async function loadUnlockedIllustratedSeedIds(): Promise<Set<number> | null> {
    try {
        const illustrated = require('./illustrated');
        const snapshot = await illustrated.getIllustratedSnapshot();
        const books = [snapshot && snapshot.crop, snapshot && snapshot.mutant];
        const unlocked = new Set<number>();
        let entries = 0;
        for (const book of books) {
            const items = Array.isArray(book && book.items) ? book.items : [];
            for (const item of items) {
                entries++;
                const seedId = Math.max(0, Number(item && item.seedId) || 0);
                if (seedId > 0 && item && item.unlocked === true) unlocked.add(seedId);
            }
        }
        if (!entries) return null;
        return unlocked;
    } catch (error: any) {
        logWarn('商城', `稀有商店图鉴读取失败，本轮不按图鉴过滤: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
        return null;
    }
}

async function checkRareShopTick(options: StateOptions & {
    automation?: any;
    accountId?: string;
    getShop?: () => Promise<any>;
    buy?: (index: number, count: number, expected: any) => Promise<any>;
} = {}): Promise<{ skipped?: string; bought: any[]; notifications: PushNotification[]; nextRefreshTime: number }> {
    const automation = options.automation || require('../models/store').getAutomation() || {};
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', bought: [], notifications: [], nextRefreshTime: 0 };

    const accountId = String(options.accountId || process.env.FARM_ACCOUNT_ID || 'default');
    const dateKey = getSystemDateKey();
    const tickOptions: TickOptions = {
        accountId,
        unlockedIllustratedSeedIds: automation.rare_shop_only_missing_illustrated === true
            ? await loadUnlockedIllustratedSeedIds()
            : null,
    };
    const commerce = require('./commerce');
    const getShop = options.getShop || commerce.getRareShop;
    const buy = options.buy || ((index: number, count: number, expected: any) => commerce.purchaseRareShop(index, count, expected));

    let shop: any;
    try {
        shop = await getShop();
    } catch (error: any) {
        if (isRareShopNotOpenError(error)) {
            if (notOpenLoggedDay.get(accountId) !== dateKey) {
                notOpenLoggedDay.set(accountId, dateKey);
                log('商城', '稀有商店暂未开放，跳过自动巡查', {
                    module: 'shop', event: '稀有商店自动化', result: 'not_open',
                });
            }
            return { skipped: 'not_open', bought: [], notifications: [], nextRefreshTime: 0 };
        }
        logWarn('商城', `稀有商店读取失败: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
        return { skipped: 'error', bought: [], notifications: [], nextRefreshTime: 0 };
    }
    const cycleKey = resolveCycleKey(shop, dateKey);
    tickOptions.cycleKey = cycleKey;
    const state = loadAccountState(accountId, dateKey, options, cycleKey);

    const decision = decideRareShopTick(shop, automation, state, dateKey, tickOptions);
    const bought = await buySlots(decision.buyCandidates, buy, state);
    saveAccountState(accountId, state, options);

    const notifications: PushNotification[] = [];
    if (bought.length && automation.rare_shop_purchase_notify === true) {
        const lines = bought.map(({ slot, result }) => {
            const reward = result?.purchase?.reward || slot.reward;
            return `${reward?.name || '稀有种子'} x${reward?.count || 1}`;
        });
        notifications.push({
            type: 'rareShopPurchase',
            title: '稀有商店已自动领取',
            content: lines.join('、'),
        } as PushNotification);
    }
    return { bought, notifications, nextRefreshTime: toEpochMs(shop?.nextRefreshTime) };
}

module.exports = {
    RARE_SHOP_AUTOMATION_KEYS,
    GOLD_ITEM_ID,
    DIAMOND_ITEM_ID,
    CYCLE_BUFFER_MS,
    CYCLE_RETRY_MS,
    emptyState,
    toEpochMs,
    resolveCycleKey,
    slotKey,
    normalizeState,
    isRareShopAutomationEnabled,
    rareShopConfigChanged,
    isCurrencyAllowed,
    resolveNextCycleDelayMs,
    decideRareShopTick,
    checkRareShopTick,
};
