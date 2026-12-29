const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRanchSetting, RANCH_AUTOMATION_DEFAULTS } = require('../dist/config/ranch-automation');

test('牧场养殖策略支持 book_priority（图鉴优先），非法值仍被拒绝', () => {
    assert.equal(normalizeRanchSetting('ranch_strategy', 'book_priority'), 'book_priority');
    assert.throws(() => normalizeRanchSetting('ranch_strategy', 'unknown'), /有效的养殖策略/);
});

