import type { AccountConfig } from '../../types/config';
export {};

export type AccountConfigCopyScope = 'farm' | 'ranch' | 'restaurant';

export interface AccountConfigCopyOptions {
    scopes?: Partial<Record<AccountConfigCopyScope, boolean>>;
    includeFriendIds?: boolean;
}

const FARM_TOP_LEVEL_KEYS = [
    'plantingStrategy',
    'preferredSeedId',
    'intervals',
    'friendQuietHours',
    'friendBlacklist',
    'friendBadTargets',
    'plantBlacklist',
    'stealDelaySeconds',
    'plantOrderRandom',
    'plantDelaySeconds',
    'plantIntervalSeconds',
    'fertilizerBuyOrganicCount',
    'fertilizerBuyOrganicThresholdHours',
    'fertilizerBuyNormalCount',
    'fertilizerBuyNormalThresholdHours',
    'fertilizerBuyCheckIntervalMinutes',
    'emailClaimHour',
    'bagSeedPriority',
    'bagSeedMultiLandReservationEnabled',
    'bagSeedLandTypes',
    'bagSeedDefaultLandTypes',
    'bagSeedFallbackStrategy',
    'autoAcceptFriendMinLevel',
    'autoAcceptRequireOwnLevel',
    'autoAcceptHarvestStealEnabled',
    'autoAcceptHarvestStealHarvest',
    'autoAcceptHarvestStealSteal',
    'knownFriendGidSyncCooldownSec',
    'friendsListCacheTtlSec',
] as const;

const RANCH_TOP_LEVEL_KEYS = ['ranchFriendBlacklist'] as const;

/** 账号间不同的固定好友 ID 设置：未勾选时保留目标账号自己的值。 */
export const FRIEND_ID_AUTOMATION_KEYS: Set<string> = new Set([
    'travel_auto_invite_uids',
    'travel_auto_accept_uids',
    'restaurant_friend_gids',
    'restaurant_friend_blacklist',
    'restaurant_decor_gift_gids',
    'close_friend_auto_gids',
]);

export const FRIEND_ID_TOP_LEVEL_KEYS: Set<string> = new Set([
    'friendBlacklist',
    'friendBadTargets',
    'ranchFriendBlacklist',
]);

function cloneValue(value: any): any {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        const out: Record<string, any> = {};
        for (const [key, item] of Object.entries(value)) out[key] = cloneValue(item);
        return out;
    }
    return value;
}

function scopeOfAutomationKey(key: string): AccountConfigCopyScope {
    if (key.startsWith('ranch_')) return 'ranch';
    if (key.startsWith('restaurant_')) return 'restaurant';
    return 'farm';
}

/**
 * 从源账号配置生成用于复制到目标账号的部分快照：
 * - 范围按 automation 前缀划分：ranch_*→牧场、restaurant_*→餐厅，其余→农场；
 * - 好友 ID 相关字段仅在 includeFriendIds 为 true 时复制，否则不放进快照，保留目标账号原值；
 * - knownFriendGids 是账号自己的好友缓存，不随配置复制。
 */
export function buildConfigCopySnapshot(
    source: Partial<AccountConfig> | undefined,
    options: AccountConfigCopyOptions = {},
): Record<string, any> {
    const scopes = {
        farm: options.scopes?.farm === true,
        ranch: options.scopes?.ranch === true,
        restaurant: options.scopes?.restaurant === true,
    };
    const includeFriendIds = options.includeFriendIds === true;
    const snapshot: Record<string, any> = {};

    const automation: Record<string, any> = {};
    for (const [key, value] of Object.entries(source?.automation || {})) {
        const scope = scopeOfAutomationKey(key);
        if (!scopes[scope]) continue;
        if (!includeFriendIds && FRIEND_ID_AUTOMATION_KEYS.has(key)) continue;
        automation[key] = cloneValue(value);
    }
    if (Object.keys(automation).length > 0) snapshot.automation = automation;

    if (scopes.farm) {
        for (const key of FARM_TOP_LEVEL_KEYS) {
            if (!includeFriendIds && FRIEND_ID_TOP_LEVEL_KEYS.has(key)) continue;
            if ((source as any)?.[key] !== undefined) snapshot[key] = cloneValue((source as any)[key]);
        }
    }
    if (scopes.ranch) {
        for (const key of RANCH_TOP_LEVEL_KEYS) {
            if (!includeFriendIds && FRIEND_ID_TOP_LEVEL_KEYS.has(key)) continue;
            if ((source as any)?.[key] !== undefined) snapshot[key] = cloneValue((source as any)[key]);
        }
    }
    return snapshot;
}
