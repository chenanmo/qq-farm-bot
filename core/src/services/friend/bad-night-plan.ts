export {};

/**
 * 凌晨捣乱的纯规划逻辑（无网络依赖，便于单测）。
 *
 * 业务约束：
 * - 只在 00:30–07:30 这个凌晨窗口执行，避免和白天好友巡查抢流量；
 * - 只处理当前上场护主犬的好友：先帮对方务农（清除需要处理的草/虫/水），再放草/放虫；
 * - 自己刚放下的草/虫无法再由自己务农，所以后续轮次要把这些地排除在“帮忙”之外；
 * - 每轮好友数有上限并按轮换窗口推进，避免一分钟内把全部好友进一遍。
 */

export const BAD_NIGHT_START_MINUTES = 30;
export const BAD_NIGHT_END_MINUTES = 7 * 60 + 30;
export const BAD_NIGHT_ROUND_INTERVAL_MS = 60 * 1000;
export const BAD_NIGHT_IDLE_INTERVAL_MS = 5 * 60 * 1000;
export const BAD_NIGHT_MAX_FRIENDS_PER_ROUND = 20;

/** 当前分钟数（0-1439）是否落在 00:30–07:30。 */
export function isBadNightWindowAt(minutes: number): boolean {
    const value = Number(minutes);
    return Number.isFinite(value) && value >= BAD_NIGHT_START_MINUTES && value < BAD_NIGHT_END_MINUTES;
}

/**
 * 距离下一次可执行的分钟数：
 * - 窗口内且今天还没结束 → 0；
 * - 否则算到下一个 00:30（刚好在 00:30 但今天已完成时顺延到明天）。
 */
export function badNightDelayMinutes(minutes: number, doneToday: boolean): number {
    const value = Number(minutes);
    if (!doneToday && isBadNightWindowAt(value)) return 0;
    const delta = (BAD_NIGHT_START_MINUTES - value + 1440) % 1440;
    return delta === 0 ? 1440 : delta;
}

/** 当前窗口还剩多少毫秒；不在窗口内返回 0。 */
export function badNightRemainingWindowMs(minutes: number, nowMs: number = Date.now()): number {
    const value = Number(minutes);
    if (!isBadNightWindowAt(value)) return 0;
    const seconds = new Date(nowMs).getSeconds();
    return Math.max(0, (BAD_NIGHT_END_MINUTES - value) * 60_000 - seconds * 1000);
}

export interface FriendBadSelfPlaced {
    weeds?: Iterable<number>;
    bugs?: Iterable<number>;
}

export interface FriendBadActions {
    /** 本轮可以帮忙务农的土地（排除自己放草/放虫的地）。 */
    helpLands: number[];
    /** 本轮可以放草的土地。 */
    weedLands: number[];
    /** 本轮可以放虫的土地。 */
    bugLands: number[];
}

function uniqueLandIds(value: any): number[] {
    const source: any[] = Array.isArray(value) ? value : [];
    return [...new Set(source.map((id: any) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0))];
}

function toIdSet(value: Iterable<number> | undefined): Set<number> {
    return new Set(uniqueLandIds(Array.from(value || [])));
}

/**
 * 单个好友这一轮的动作规划：
 * 1. 先算帮忙：三种求助土地合并，去掉自己已放草/放虫的地；
 * 2. 再算捣乱：放草优先，剩余额度再放虫；自己已经放过的地不再重复。
 */
export function planFriendBadActions(
    status: any,
    selfPlaced: FriendBadSelfPlaced | null | undefined,
    remaining: number,
): FriendBadActions {
    const placedWeeds = toIdSet(selfPlaced?.weeds);
    const placedBugs = toIdSet(selfPlaced?.bugs);
    const selfTouched = new Set<number>([...placedWeeds, ...placedBugs]);

    const helpLands = uniqueLandIds([
        ...(Array.isArray(status?.needWater) ? status.needWater : []),
        ...(Array.isArray(status?.needWeed) ? status.needWeed : []),
        ...(Array.isArray(status?.needBug) ? status.needBug : []),
    ]).filter(id => !selfTouched.has(id));

    const budget = Math.max(0, Math.floor(Number(remaining) || 0));
    // 放草/放虫只认服务端当前回包：canPut* 已经排除了“我当前还占着”的地；
    // 之前放过但已被清掉的地会重新出现，可以再次放，所以这里不再按历史过滤。
    const weedLands = uniqueLandIds(status?.canPutWeed).slice(0, budget);
    const bugLands = uniqueLandIds(status?.canPutBug).slice(0, Math.max(0, budget - weedLands.length));

    return { helpLands, weedLands, bugLands };
}

export interface BadNightTarget {
    gid: number;
    name: string;
    level: number;
    /** 历史缓存里已确认有护主犬：优先访问，先把可捣乱额度花掉。 */
    protect?: boolean;
}

export interface BadNightTargetOptions {
    myGid: number;
    blacklist: Set<number>;
    invalid: Set<number>;
    specified: Set<number>;
    rotation?: number;
    max?: number;
    canScan?: (gid: number) => boolean;
    isProtectDog?: (gid: number) => boolean;
}

/**
 * 选本轮要访问的好友：
 * - 排除自己、黑名单、失效好友、暂时不能扫描的好友；
 * - 配了指定捣乱 GID 时只看这些好友；
 * - 按等级降序，超过单轮上限时按轮换窗口推进，下一轮从上次结束的位置继续。
 */
export function selectBadNightTargets(
    friends: any[],
    options: BadNightTargetOptions,
): { targets: BadNightTarget[]; nextRotation: number } {
    const myGid = Number(options.myGid) || 0;
    const blacklist = options.blacklist || new Set<number>();
    const invalid = options.invalid || new Set<number>();
    const specified = options.specified || new Set<number>();
    const canScan = typeof options.canScan === 'function' ? options.canScan : null;
    const max = Math.max(1, Math.floor(Number(options.max) || BAD_NIGHT_MAX_FRIENDS_PER_ROUND));

    const list: BadNightTarget[] = [];
    const seen = new Set<number>();
    for (const friend of Array.isArray(friends) ? friends : []) {
        const gid = Number(friend?.gid);
        if (!Number.isInteger(gid) || gid <= 0 || gid === myGid || seen.has(gid)) continue;
        seen.add(gid);
        if (blacklist.has(gid) || invalid.has(gid)) continue;
        if (specified.size > 0 && !specified.has(gid)) continue;
        if (canScan && !canScan(gid)) continue;
        list.push({
            gid,
            name: String(friend?.remark || friend?.name || `GID:${gid}`),
            level: Number(friend?.level) || 0,
            protect: !!(options.isProtectDog && options.isProtectDog(gid)),
        });
    }
    // 有护主犬记录的好友优先，先保证真正能捣乱的对象被访问到；同级再按等级倒序。
    list.sort((left, right) => (Number(!!right.protect) - Number(!!left.protect)) || (right.level - left.level));

    if (list.length <= max) return { targets: list, nextRotation: 0 };
    const start = Math.max(0, Math.floor(Number(options.rotation) || 0)) % list.length;
    const window: BadNightTarget[] = [];
    for (let offset = 0; offset < max; offset += 1) window.push(list[(start + offset) % list.length]);
    return { targets: window, nextRotation: (start + max) % list.length };
}

module.exports = {
    BAD_NIGHT_START_MINUTES,
    BAD_NIGHT_END_MINUTES,
    BAD_NIGHT_ROUND_INTERVAL_MS,
    BAD_NIGHT_IDLE_INTERVAL_MS,
    BAD_NIGHT_MAX_FRIENDS_PER_ROUND,
    isBadNightWindowAt,
    badNightDelayMinutes,
    badNightRemainingWindowMs,
    planFriendBadActions,
    selectBadNightTargets,
};
