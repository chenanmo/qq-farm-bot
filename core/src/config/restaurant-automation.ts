export const RESTAURANT_AUTOMATION_DEFAULTS = {
    // 自身自动化 / 好友自动化两个总开关默认关闭；打开后按各自独立随机间隔运行。
    restaurant_auto_own: false,
    restaurant_auto_friend: false,
    restaurant_restock: true,
    restaurant_research: true,
    restaurant_replace: true,
    restaurant_friend_mooch: true,
    restaurant_friend_clean: true,
    restaurant_study: true,
    restaurant_check_min_seconds: 240,
    restaurant_check_max_seconds: 360,
    restaurant_friend_check_min_seconds: 180,
    restaurant_friend_check_max_seconds: 300,
};

export type RestaurantAutomationConfig = typeof RESTAURANT_AUTOMATION_DEFAULTS;

export function isRestaurantIntervalKey(key: string): boolean {
    return key === 'restaurant_check_min_seconds' || key === 'restaurant_check_max_seconds'
        || key === 'restaurant_friend_check_min_seconds' || key === 'restaurant_friend_check_max_seconds';
}

export function normalizeRestaurantSetting(key: string, value: unknown): boolean | number {
    if (isRestaurantIntervalKey(key)) {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 86400) {
            throw Object.assign(new Error('餐厅巡查随机间隔必须是 1–86400 秒的整数'), { code: 'INVALID_CONFIG' });
        }
        return number;
    }
    if (typeof value !== 'boolean') throw Object.assign(new Error('餐厅自动化开关必须为布尔值'), { code: 'INVALID_CONFIG' });
    return value;
}
