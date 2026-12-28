const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRanchSetting, RANCH_AUTOMATION_DEFAULTS } = require('../dist/config/ranch-automation');
const { RESTAURANT_AUTOMATION_DEFAULTS, normalizeRestaurantSetting } = require('../dist/config/restaurant-automation');

test('牧场养殖策略支持 book_priority（图鉴优先），非法值仍被拒绝', () => {
    assert.equal(normalizeRanchSetting('ranch_strategy', 'book_priority'), 'book_priority');
    assert.throws(() => normalizeRanchSetting('ranch_strategy', 'unknown'), /有效的养殖策略/);
});

test('餐厅自动化默认关闭、间隔独立校验', () => {
    assert.equal(RESTAURANT_AUTOMATION_DEFAULTS.restaurant_auto_own, false);
    assert.equal(RESTAURANT_AUTOMATION_DEFAULTS.restaurant_auto_friend, false);
    assert.equal(normalizeRestaurantSetting('restaurant_auto_own', true), true);
    assert.equal(normalizeRestaurantSetting('restaurant_friend_check_max_seconds', 300), 300);
    assert.throws(() => normalizeRestaurantSetting('restaurant_check_min_seconds', 0), /1–86400/);
    assert.throws(() => normalizeRestaurantSetting('restaurant_auto_own', 'yes'), /布尔值/);
});
