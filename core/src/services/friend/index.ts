/**
 * 好友模块 - 统一导出
 */

export {
    badNightSchedulerDelayMs,
    getBadNightState,
    runBadNightRound,
} from './bad-night';

export {
    removeKnownFriendGid,
    syncKnownFriendGidsFromFriends,
    syncKnownFriendGidsFromRecentVisitors,
} from './gid-manager';

export {
    clearFriendPetCache,
    getFriendDogState,
    getFriendPetCacheEntries,
    getFriendPetCacheStats,
} from './pet-cache';

export {
    getFriendPetSyncStatus,
    isFriendPetSyncRunning,
    isFriendPetSyncStoppedToday,
    runFriendPetSync,
    runManualFriendPetSync,
    startFriendPetSyncTimer,
    stopFriendPetSyncForToday,
    stopFriendPetSyncTimer,
} from './pet-sync';

export {
    checkFriends,
    getOperationLimits,
    isFriendCheckRunning,
    isHelpExpLimitReached,
    onFriendApplicationReceived,
    refreshFriendCheckLoop,
    startFriendCheckLoop,
    stopFriendCheckLoop,
} from './scheduler';

export {
    cacheFriendsListFromReply,
    clearFriendsListCache,
    deleteFriend,
    doFriendOperation,
    getFriendLandsDetail,
    getFriendsList,
    getFriendsListCacheOnly,
    isFriendsListPartial,
} from './visit-strategy';
