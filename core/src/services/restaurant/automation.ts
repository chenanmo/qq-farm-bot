export {};

const { getAutomation } = require('../../models/store');
const { log } = require('../../utils/utils');
const { readSnapshot } = require('./state');
const model = require('./model');
const { inFriendQuietHours, inFarmQuietHours } = require('../friend/visit-strategy');

let nextOwnCheckAt = 0;
let nextFriendCheckAt = 0;
let running = false;
let friendCursor = 0;
let lastStudyHost = '';
let lastOwnSkipNotice = '';
let lastFriendSkipNotice = '';
let ownQuietLogged = false;
let friendQuietLogged = false;

function logEvent(event: string, message: string, result: 'ok' | 'skipped' | 'error' = 'ok', extra: Record<string, any> = {}): void {
    try {
        log('餐厅', message, { module: 'restaurant', event, result, ...extra });
    } catch { /* 日志失败不影响自动化 */ }
}

function randomIntervalMs(auto: any, scope: 'own' | 'friend'): number {
    const rawMin = Number(scope === 'friend' ? auto.restaurant_friend_check_min_seconds : auto.restaurant_check_min_seconds) || (scope === 'friend' ? 180 : 240);
    const rawMax = Number(scope === 'friend' ? auto.restaurant_friend_check_max_seconds : auto.restaurant_check_max_seconds) || (scope === 'friend' ? 300 : 360);
    const min = Math.max(1, Math.min(rawMin, rawMax));
    const max = Math.max(min, Math.max(rawMin, rawMax));
    return (min + Math.floor(Math.random() * (max - min + 1))) * 1000;
}

function ownEnabled(auto: any): boolean {
    return auto.restaurant_auto_own === true && (auto.restaurant_restock === true || auto.restaurant_research === true || auto.restaurant_replace === true);
}

function friendEnabled(auto: any): boolean {
    return auto.restaurant_auto_friend === true
        && (auto.restaurant_friend_mooch === true || auto.restaurant_friend_clean === true || auto.restaurant_study === true);
}

function getRoutineState(): any {
    const auto = getAutomation();
    const own = ownEnabled(auto) ? nextOwnCheckAt : Infinity;
    const friend = friendEnabled(auto) ? nextFriendCheckAt : Infinity;
    const next = Math.min(own, friend);
    return { doneToday: !Number.isFinite(next), nextCheckAt: next, ownNextCheckAt: own, friendNextCheckAt: friend };
}

async function act(action: string, input: any, options: { quietSkip?: boolean } = {}): Promise<any> {
    const actions = require('./actions');
    try {
        return await actions.operate(action, input);
    } catch (cause: any) {
        const message = String(cause?.message || cause || '操作失败');
        if (options.quietSkip && /暂无可|无需|没有可|已满|不存在|未上架/.test(message)) return { status: 'skipped', notice: message };
        throw cause;
    }
}

/** 自家餐厅：自动补货、自动学习新菜/配菜、上架最新的主食和配菜。 */
async function runOwn(auto: any): Promise<void> {
    const snapshot = await readSnapshot('overview');
    if (!snapshot?.exists) return;
    const recipes = Array.isArray(snapshot.recipes) ? snapshot.recipes : [];
    const slots = Array.isArray(snapshot.slots) ? snapshot.slots : [];

    if (auto.restaurant_restock) {
        const needRestock = slots.filter((s: any) => s.active && s.dishId > 0 && s.maxStock > 0 && s.stock < s.maxStock);
        if (needRestock.length) {
            try {
                const result = await act('restock', { all: true }, { quietSkip: true });
                if (result?.status === 'confirmed') logEvent('restaurant_auto_restock', result.notice || `已补货 ${needRestock.length} 个槽位`);
                else if (result?.notice && result.notice !== lastOwnSkipNotice) {
                    lastOwnSkipNotice = result.notice;
                    logEvent('restaurant_auto_restock', result.notice, 'skipped');
                }
            } catch (cause: any) {
                logEvent('restaurant_auto_restock', `自动补货失败：${cause?.message || cause}`, 'error');
            }
        }
    }

    if (auto.restaurant_research) {
        const researchable = recipes.filter((r: any) => r.canResearch || (r.type === 'side' && r.status === 1))
            .sort((a: any, b: any) => a.level - b.level || a.recipeId - b.recipeId);
        for (const recipe of researchable) {
            try {
                const result = await act('research', { recipeId: recipe.recipeId }, { quietSkip: true });
                if (result?.status === 'confirmed') {
                    logEvent('restaurant_auto_research', result.notice || `已开始研发 ${recipe.name}`);
                    break;
                }
            } catch (cause: any) {
                logEvent('restaurant_auto_research', `${recipe.name} 自动研发失败：${cause?.message || cause}`, 'skipped');
                break;
            }
        }
    }

    if (auto.restaurant_replace) {
        // 最新 = 等级最高；主食只选已掌握的，配菜选未等级锁定的。
        const mains = recipes.filter((r: any) => r.type !== 'side' && r.mastered)
            .sort((a: any, b: any) => b.level - a.level || b.recipeId - a.recipeId);
        const sides = recipes.filter((r: any) => r.type === 'side' && !r.levelLocked)
            .sort((a: any, b: any) => b.level - a.level || b.recipeId - a.recipeId);
        for (const [kind, pool] of [[1, mains], [2, sides]] as const) {
            const activeSlots = slots.filter((s: any) => s.active && s.kind === kind).sort((a: any, b: any) => a.slotId - b.slotId);
            for (let i = 0; i < activeSlots.length; i++) {
                const slot = activeSlots[i];
                const desired = pool[i];
                if (!desired || slot.dishId === desired.recipeId) continue;
                try {
                    const result = await act('replaceDish', { slotId: slot.slotId, dishId: desired.recipeId }, { quietSkip: true });
                    if (result?.status === 'confirmed') logEvent('restaurant_auto_replace', result.notice || `槽位 ${slot.slotId} 已上架 ${desired.name}`);
                } catch (cause: any) {
                    logEvent('restaurant_auto_replace', `槽位 ${slot.slotId} 上架 ${desired.name} 失败：${cause?.message || cause}`, 'skipped');
                }
            }
        }
    }
}

async function friendList(): Promise<any[]> {
    let friends = model.mapFriends();
    if (friends.length) return friends.filter((f: any) => f.gid);
    try {
        const api = require('../friend/api');
        const { extractReplyFriends } = require('../friend/gid-manager');
        const reply = await api.getAllFriends();
        const list = extractReplyFriends(reply) || [];
        friends = list.map((f: any) => ({ gid: String(f.gid || ''), name: String(f.name || f.nick || ''), level: Number(f.level || 0) })).filter((f: any) => f.gid);
    } catch (cause: any) {
        logEvent('restaurant_auto_friend', `读取好友列表失败：${cause?.message || cause}`, 'error');
        return [];
    }
    return friends;
}

/** 好友餐厅：一键偷吃、一键打扫、自动偷师（按菜品等级优先，轮换好友不连续同一人）。 */
async function runFriend(auto: any): Promise<void> {
    const friends = await friendList();
    if (!friends.length) return;
    const start = friendCursor % friends.length;
    const ordered = [...friends.slice(start), ...friends.slice(0, start)];

    if (auto.restaurant_friend_mooch) {
        let mooched = 0;
        for (const friend of ordered.slice(0, 12)) {
            try {
                const result = await act('moochDish', { gid: friend.gid }, { quietSkip: true });
                if (result?.status === 'confirmed' && result.completed > 0) {
                    mooched += 1;
                    logEvent('restaurant_auto_mooch', `${friend.name || friend.gid}：${result.notice}`);
                }
            } catch (cause: any) {
                logEvent('restaurant_auto_mooch', `${friend.name || friend.gid} 偷吃失败：${cause?.message || cause}`, 'skipped');
            }
        }
        if (mooched) friendCursor = (start + 1) % friends.length;
    }

    if (auto.restaurant_friend_clean) {
        let cleaned = 0;
        for (const friend of ordered.slice(0, 12)) {
            try {
                const result = await act('cleanTrash', { gid: friend.gid }, { quietSkip: true });
                if (result?.status === 'confirmed' && result.completed > 0) {
                    cleaned += 1;
                    logEvent('restaurant_auto_clean', `${friend.name || friend.gid}：${result.notice}`);
                }
            } catch (cause: any) {
                logEvent('restaurant_auto_clean', `${friend.name || friend.gid} 打扫失败：${cause?.message || cause}`, 'skipped');
            }
        }
    }

    if (auto.restaurant_study) {
        // 先试轮换后的人，优先选等级最高的菜谱；最后才回退到上一次那个人。
        const orderedForStudy = lastStudyHost
            ? [...ordered.filter((f: any) => f.gid !== lastStudyHost), ...ordered.filter((f: any) => f.gid === lastStudyHost)]
            : ordered;
        let dispatched = false;
        for (const friend of orderedForStudy.slice(0, 8)) {
            try {
                const visit = await act('visitFriend', { gid: friend.gid });
                const candidates = Array.isArray(visit?.visit?.studyCandidates) ? visit.visit.studyCandidates : [];
                const best = candidates
                    .filter((c: any) => c.recipeId > 0)
                    .sort((a: any, b: any) => Number(b.dish?.level || 0) - Number(a.dish?.level || 0)
                        || Number(b.expectedProficiency || 0) - Number(a.expectedProficiency || 0))[0];
                if (!best) continue;
                const result = await act('dispatchStudy', { gid: friend.gid, recipeId: best.recipeId });
                logEvent('restaurant_auto_study', `${friend.name || friend.gid}：${result?.notice || `已开始偷师 ${best.dish?.name || best.recipeId}`}`);
                lastStudyHost = friend.gid;
                friendCursor = (friends.findIndex((f: any) => f.gid === friend.gid) + 1) % friends.length;
                dispatched = true;
                break;
            } catch (cause: any) {
                logEvent('restaurant_auto_study', `${friend.name || friend.gid} 偷师失败：${cause?.message || cause}`, 'skipped');
            }
        }
        if (!dispatched && lastFriendSkipNotice !== 'study-empty') {
            lastFriendSkipNotice = 'study-empty';
        }
    }
}

async function run(): Promise<void> {
    if (running) return;
    const auto: any = getAutomation();
    const now = Date.now();
    const ownQuiet = inFarmQuietHours();
    const friendQuiet = inFriendQuietHours();
    if (ownQuiet && ownEnabled(auto) && now >= nextOwnCheckAt) {
        nextOwnCheckAt = now + 5 * 60_000;
        if (!ownQuietLogged) {
            ownQuietLogged = true;
            logEvent('restaurant_auto_own', '安静时段，跳过自身餐厅自动化', 'skipped', { reason: 'quiet_hours' });
        }
    } else if (!ownQuiet) ownQuietLogged = false;
    if (friendQuiet && friendEnabled(auto) && now >= nextFriendCheckAt) {
        nextFriendCheckAt = now + 5 * 60_000;
        if (!friendQuietLogged) {
            friendQuietLogged = true;
            logEvent('restaurant_auto_friend', '安静时段，跳过好友餐厅自动化', 'skipped', { reason: 'quiet_hours' });
        }
    } else if (!friendQuiet) friendQuietLogged = false;
    const runOwnDue = ownEnabled(auto) && now >= nextOwnCheckAt;
    const runFriendDue = friendEnabled(auto) && now >= nextFriendCheckAt;
    if (!runOwnDue && !runFriendDue) return;
    running = true;
    try {
        if (runOwnDue) {
            nextOwnCheckAt = now + randomIntervalMs(auto, 'own');
            try { await runOwn(auto); } catch (cause: any) {
                nextOwnCheckAt = Date.now() + Math.max(randomIntervalMs(auto, 'own'), 5 * 60_000);
                logEvent('restaurant_auto_own', `自家餐厅自动化失败：${cause?.message || cause}`, 'error');
            }
        }
        if (runFriendDue) {
            nextFriendCheckAt = now + randomIntervalMs(auto, 'friend');
            try { await runFriend(auto); } catch (cause: any) {
                nextFriendCheckAt = Date.now() + Math.max(randomIntervalMs(auto, 'friend'), 3 * 60_000);
                logEvent('restaurant_auto_friend', `好友餐厅自动化失败：${cause?.message || cause}`, 'error');
            }
        }
    } finally {
        running = false;
    }
}

function resetSchedule(): void {
    nextOwnCheckAt = 0;
    nextFriendCheckAt = 0;
    friendCursor = 0;
    lastStudyHost = '';
    lastOwnSkipNotice = '';
    lastFriendSkipNotice = '';
}

module.exports = { run, getRoutineState, resetSchedule };
