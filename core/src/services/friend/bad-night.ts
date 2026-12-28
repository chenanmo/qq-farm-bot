export {};

/**
 * 凌晨捣乱：00:30–07:30 独立于好友巡查执行。
 *
 * 每一轮对候选好友做两件事，顺序不能反：
 *   1. 只有当前上场护主犬的好友才进入流程，没有护主犬的直接跳过；
 *   2. 对该好友先看有没有需要务农的地（草/虫/水），有就一键务农；
 *   3. 再在自己的每日额度内放草/放虫。
 * 因为自己刚放下的草/虫无法再由自己务农，所以每轮会记录本次放过的地，
 * 后续轮次只对这些地执行捣乱，不再尝试帮忙。
 *
 * 调度由 worker 的单次定时器驱动：本轮结束后 1 分钟再查；如果一整轮无事可做，
 * 拉长到 5 分钟；额度用完或窗口结束后，直接把下一次定时排到明天 00:30。
 */

const plan = require('./bad-night-plan');
const {
    getAllFriends, enterFriendFarm, leaveFriendFarm, helpFarming,
    putWeedsDetailed, putInsectsDetailed,
} = require('./api');
const { analyzeFriendLands, handleFriendAccessError, inFriendQuietHours } = require('./visit-strategy');
const { canScanFriend, extractReplyFriends, getInvalidKnownFriendGidSet } = require('./gid-manager');
const {
    checkDailyReset, isFriendCheckRunning, getRemainingBadOperationTimes,
    isBadOperationLimitReached, getCanGetHelpExp,
} = require('./scheduler');
const { getFriendBlacklist, getFriendBadTargets, getPlantBlacklist, isAutomationOn } = require('../../models/store');
const { getFriendDogState, isProtectDogVerified } = require('./pet-cache');
const { getUserState, getGatewayLoad } = require('../../utils/network');
const { isGatewayHealthyForBusiness, isGatewayYieldError } = require('../../utils/low-priority-gate');
const { runWithRequestClass } = require('../../utils/request-context');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { recordOperation } = require('../stats');
const { toNum, log, logWarn, sleep, getSystemDateKey, getSystemClockMinutes } = require('../../utils/utils');

const ROSTER_TTL_MS = 10 * 60 * 1000;
const MAX_BAD_PER_ROUND = 30;
const FRIEND_VISIT_GAP_MS = 300;

interface SelfPlacedLands {
    weeds: Set<number>;
    bugs: Set<number>;
}

let running = false;
let dateKey = '';
let stoppedDateKey = '';
let stopReason = '';
let roundRotation = 0;
let roster: { at: number; friends: any[] } | null = null;
const selfPlaced = new Map<number, SelfPlacedLands>();
// 同一位好友一天只提示一次护主犬判定结果，避免每分钟刷屏。
const dogDecisionLogged = new Set<number>();
let lastRoundAt = 0;
let nextRunAt = 0;
let lastResult = '';
let lastError = '';
let totalBad = 0;
let totalHelped = 0;

function ensureDailyState(): string {
    const today = getSystemDateKey();
    if (dateKey !== today) {
        dateKey = today;
        stoppedDateKey = '';
        stopReason = '';
        roundRotation = 0;
        roster = null;
        selfPlaced.clear();
        dogDecisionLogged.clear();
        totalBad = 0;
        totalHelped = 0;
        nextRunAt = 0;
        lastResult = '';
        lastError = '';
    }
    return today;
}

function isDoneToday(): boolean {
    const today = ensureDailyState();
    return stoppedDateKey === today || isBadOperationLimitReached();
}

function retryAfter(ms: number): any {
    nextRunAt = Date.now() + Math.max(1000, ms);
    return { retryIn: ms };
}

function markDone(reason: 'quota' | 'window'): void {    const today = ensureDailyState();
    if (stoppedDateKey === today && stopReason === reason) return;
    stoppedDateKey = today;
    stopReason = reason;
    nextRunAt = 0;
    lastRoundAt = Date.now();
    lastResult = `done:${reason}`;
    log('好友', reason === 'quota'
        ? '凌晨捣乱额度已用完，今天不再执行'
        : '凌晨捣乱窗口已结束，剩余额度留到明天', {
        module: 'friend', event: '凌晨捣乱', result: 'done', reason,
    });
}

/** 下一次调度应等待的毫秒数：窗口内待执行返回 5 秒，其余情况排到下一个 00:30。 */
export function badNightSchedulerDelayMs(doneToday?: boolean): number {
    ensureDailyState();
    const done = doneToday === undefined ? isDoneToday() : !!doneToday;
    return plan.badNightDelayMinutes(getSystemClockMinutes(), done) * 60_000 + 5_000;
}

/** 供状态接口使用。 */
export function getBadNightState(): any {
    const today = ensureDailyState();
    const done = stoppedDateKey === today || isBadOperationLimitReached();
    const minutes = getSystemClockMinutes();
    const enabled = isAutomationOn('friend_bad');
    const scheduledInMs = nextRunAt > Date.now()
        ? nextRunAt - Date.now()
        : plan.badNightDelayMinutes(minutes, done) * 60_000 + 5_000;
    return {
        enabled,
        doneToday: done,
        doneReason: done ? (stopReason || 'quota') : '',
        inWindow: plan.isBadNightWindowAt(minutes),
        running,
        nextRunInMs: enabled ? scheduledInMs : 0,
        lastRoundAt,
        lastResult,
        lastError,
        badCount: totalBad,
        helped: totalHelped,
        remaining: getRemainingBadOperationTimes(),
    };
}

async function loadRoster(): Promise<any[]> {
    if (roster && Date.now() - roster.at < ROSTER_TTL_MS) return roster.friends;
    const reply: any = await runExclusiveAutomationTask('friend_bad_list', () => getAllFriends(false, 'low'));
    const friends: any[] = extractReplyFriends(reply);
    roster = { at: Date.now(), friends };
    return friends;
}

function selfPlacedFor(gid: number): SelfPlacedLands {
    const existing = selfPlaced.get(gid);
    if (existing) return existing;
    const created: SelfPlacedLands = { weeds: new Set(), bugs: new Set() };
    selfPlaced.set(gid, created);
    return created;
}

async function visitFriendForBad(
    friend: { gid: number; name: string; level: number },
    myGid: number,
    accountId: string,
    remaining: number,
): Promise<{ bad: number; helped: number } | null> {
    const gid = friend.gid;
    let entered = false;

    if (isFriendCheckRunning() || !isGatewayHealthyForBusiness(getGatewayLoad())) return null;

    try {
        const enterReply: any = await enterFriendFarm(gid);
        entered = true;
        const lands: any[] = Array.isArray(enterReply?.lands) ? enterReply.lands : [];
        if (lands.length === 0) return { bad: 0, helped: 0 };

        const status: any = analyzeFriendLands(lands, myGid, friend.name, {
            plantBlacklist: getPlantBlacklist(accountId),
        });
        const placed = selfPlacedFor(gid);
        // 服务端重新允许放草/放虫，说明这块地上自己原来的草/虫已经被清掉：
        // 从“自己占着”的记录里移除，后续轮次可以正常帮忙，也可以再次捣乱。
        for (const landId of Array.isArray(status.canPutWeed) ? status.canPutWeed : []) placed.weeds.delete(Number(landId));
        for (const landId of Array.isArray(status.canPutBug) ? status.canPutBug : []) placed.bugs.delete(Number(landId));
        const actions = plan.planFriendBadActions(status, placed, remaining);

        let helped = 0;
        let helpOperations = 0;
        let weedOk = 0;
        let bugOk = 0;
        const parts: string[] = [];

        // 只有当前上场护主犬的好友才进入本次流程：Enter 回包已顺手刷新护主犬缓存，
        // 这里读的是本次新鲜结论。没有护主犬的好友直接跳过，不额外做务农。
        const hasProtectDog: boolean = getFriendDogState(gid) === 'protect';
        if (!dogDecisionLogged.has(gid)) {
            dogDecisionLogged.add(gid);
            log('好友', hasProtectDog
                ? `${friend.name}: 检测到护主犬，开始务农/捣乱`
                : `${friend.name}: 没有护主犬，跳过`, {
                module: 'friend', event: '凌晨捣乱', result: hasProtectDog ? 'start' : 'skipped', friendGid: gid,
            });
        }
        if (!hasProtectDog) return { bad: 0, helped: 0 };

        // 1. 先务农：自己放过的草/虫地已在规划里排除，避免注定失败的帮忙请求。
        // 这一步是凌晨捣乱流程的一部分，不依赖普通好友帮忙开关；只遵守经验上限。
        if (actions.helpLands.length > 0) {
            const stopWhenExpLimit: boolean = !!isAutomationOn('friend_help_exp_limit');
            if (!stopWhenExpLimit || getCanGetHelpExp()) {
                try {
                    const outcome: any = await helpFarming(gid, actions.helpLands, stopWhenExpLimit);
                    helped = Math.max(0, toNum(outcome?.landCount));
                    helpOperations = Math.max(0, toNum(outcome?.operationCount));
                    if (helpOperations > 0) recordOperation('helpFarming', helpOperations);
                    if (helped > 0) parts.push(`务农${helped}块/${helpOperations}项`);
                    if (toNum(outcome?.dogSkillGiftCount) > 0) parts.push(`同气连枝礼包x${toNum(outcome.dogSkillGiftCount)}`);
                } catch (error: any) {
                    if (isGatewayYieldError(error)) throw error;
                    logWarn('好友', `凌晨捣乱务农失败（${friend.name}）：${error?.message || error}`, {
                        module: 'friend', event: '凌晨捣乱', result: 'error', friendGid: gid,
                    });
                }
            }
        }

        // 2. 再捣乱：放草优先，剩余额度放虫；服务端回包确认的地记入“自己放过”。
        if (actions.weedLands.length > 0 && !isBadOperationLimitReached()) {
            const result = await putWeedsDetailed(gid, actions.weedLands);
            weedOk = Math.max(0, toNum(result.ok));
            for (const landId of result.okLandIds || []) placed.weeds.add(Number(landId));
            if (weedOk > 0) {
                recordOperation('weed', weedOk);
                parts.push(`放草${weedOk}`);
            }
            if (result.limitReached) markDone('quota');
        }

        if (actions.bugLands.length > 0 && !isBadOperationLimitReached() && weedOk < remaining) {
            const result = await putInsectsDetailed(gid, actions.bugLands);
            bugOk = Math.max(0, toNum(result.ok));
            for (const landId of result.okLandIds || []) placed.bugs.add(Number(landId));
            if (bugOk > 0) {
                recordOperation('bug', bugOk);
                parts.push(`放虫${bugOk}`);
            }
            if (result.limitReached) markDone('quota');
        }

        if (parts.length > 0) {
            log('好友', `${friend.name}: ${parts.join('/')}`, {
                module: 'friend', event: '凌晨捣乱', result: 'ok', friendGid: gid,
            });
        }
        return { bad: weedOk + bugOk, helped };
    } catch (error: any) {
        if (isGatewayYieldError(error) || String(error?.message || '').includes('stage=pending')) throw error;
        const handled = handleFriendAccessError(gid, friend.name, error, entered);
        if (!handled.handled) {
            logWarn('好友', `凌晨捣乱进入 ${friend.name} 农场失败：${error?.message || error}`, {
                module: 'friend', event: '凌晨捣乱', result: 'error', friendGid: gid,
            });
        }
        return { bad: 0, helped: 0 };
    } finally {
        if (entered) await leaveFriendFarm(gid);
    }
}

async function runRound(): Promise<any> {
    const today = ensureDailyState();
    if (!isAutomationOn('friend_bad')) return { done: true, reason: 'switch_off' };
    if (stoppedDateKey === today || isBadOperationLimitReached()) {
        return { done: true, reason: stopReason || 'quota' };
    }

    const minutes = getSystemClockMinutes();
    if (!plan.isBadNightWindowAt(minutes)) return { done: true, reason: 'outside_window' };
    // 凌晨捣乱属于好友任务：静默时段内暂停，窗口结束前恢复。
    if (inFriendQuietHours()) return retryAfter(60_000);
    if (running) return retryAfter(30_000);
    if (isFriendCheckRunning()) return retryAfter(30_000);
    if (!isGatewayHealthyForBusiness(getGatewayLoad())) return retryAfter(60_000);

    const windowMs = plan.badNightRemainingWindowMs(minutes);
    if (windowMs <= 0) {
        markDone('window');
        return { done: true, reason: 'window' };
    }

    running = true;
    const windowEndAt = Date.now() + windowMs;
    let bad = 0;
    let helped = 0;
    let visited = 0;
    try {
        checkDailyReset();
        const state: any = getUserState();
        const myGid = toNum(state?.gid);
        if (!myGid) return retryAfter(60_000);

        const accountId = process.env.FARM_ACCOUNT_ID || '';
        const friends = await loadRoster();
        if (friends.length === 0) {
            lastResult = 'idle';
            return retryAfter(plan.BAD_NIGHT_IDLE_INTERVAL_MS);
        }

        const selection = plan.selectBadNightTargets(friends, {
            myGid,
            blacklist: new Set(getFriendBlacklist(accountId)),
            invalid: getInvalidKnownFriendGidSet(),
            specified: new Set(getFriendBadTargets(accountId)),
            rotation: roundRotation,
            max: plan.BAD_NIGHT_MAX_FRIENDS_PER_ROUND,
            canScan: canScanFriend,
            isProtectDog: isProtectDogVerified,
        });
        roundRotation = selection.nextRotation;
        if (selection.targets.length === 0) {
            lastResult = 'idle';
            return retryAfter(plan.BAD_NIGHT_IDLE_INTERVAL_MS);
        }

        let remaining = getRemainingBadOperationTimes();
        if (remaining <= 0) {
            markDone('quota');
            return { done: true, reason: 'quota' };
        }
        const roundCap = Math.min(remaining, MAX_BAD_PER_ROUND);

        for (const friend of selection.targets) {
            if (!isAutomationOn('friend_bad')) break;
            if (Date.now() >= windowEndAt) {
                markDone('window');
                break;
            }
            if (isBadOperationLimitReached()) {
                markDone('quota');
                break;
            }
            if (isFriendCheckRunning() || !isGatewayHealthyForBusiness(getGatewayLoad())) break;

            const outcome = await runExclusiveAutomationTask('friend_bad_visit', () => (
                visitFriendForBad(friend, myGid, accountId, remaining)
            ));
            if (outcome === null) break;
            visited += 1;
            bad += outcome.bad;
            helped += outcome.helped;
            remaining = Math.max(0, remaining - outcome.bad);
            if (remaining === 0 || isBadOperationLimitReached()) {
                markDone('quota');
                break;
            }
            if (bad >= roundCap) break;
            await sleep(FRIEND_VISIT_GAP_MS);
        }

        totalBad += bad;
        totalHelped += helped;
        lastRoundAt = Date.now();
        const done = isDoneToday();
        lastResult = done ? `done:${stopReason}` : (bad > 0 || helped > 0 ? 'ok' : 'idle');
        // 有候选好友就按 1 分钟继续轮换（可能还有未同步到护主犬缓存的好友）；
        // 只有完全没有候选时才拉长到 5 分钟。
        const retryIn = done ? 0 : (selection.targets.length > 0 ? plan.BAD_NIGHT_ROUND_INTERVAL_MS : plan.BAD_NIGHT_IDLE_INTERVAL_MS);
        nextRunAt = retryIn > 0 ? Date.now() + retryIn : 0;
        return {
            done,
            reason: done ? stopReason : undefined,
            bad,
            helped,
            visited,
            retryIn: done ? undefined : retryIn,
        };
    } catch (error: any) {
        lastError = String(error?.message || error || '凌晨捣乱失败');
        lastRoundAt = Date.now();
        lastResult = 'error';
        logWarn('好友', `凌晨捣乱本轮失败：${lastError}`, {
            module: 'friend', event: '凌晨捣乱', result: 'error',
        });
        return retryAfter(60_000);
    } finally {
        running = false;
    }
}

/** 执行一轮凌晨捣乱。整轮使用 friend 请求班次，单个好友进入/操作由自动任务锁串行。 */
export function runBadNightRound(): Promise<any> {
    return runWithRequestClass('friend', runRound);
}

/** 仅供测试与停机使用。 */
export function resetBadNightState(): void {
    running = false;
    dateKey = '';
    stoppedDateKey = '';
    stopReason = '';
    roundRotation = 0;
    roster = null;
    selfPlaced.clear();
    dogDecisionLogged.clear();
    lastRoundAt = 0;
    nextRunAt = 0;
    lastResult = '';
    lastError = '';
    totalBad = 0;
    totalHelped = 0;
}

module.exports = {
    BAD_NIGHT_START_MINUTES: plan.BAD_NIGHT_START_MINUTES,
    BAD_NIGHT_END_MINUTES: plan.BAD_NIGHT_END_MINUTES,
    getBadNightState,
    badNightSchedulerDelayMs,
    runBadNightRound,
    resetBadNightState,
};
