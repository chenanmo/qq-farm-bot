const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveSeedLandTypes } = require('../dist/services/farm/planting');
const { normalizeBagSeedDefaultLandTypes } = require('../dist/models/store/shared-state');

test('种子单独配置优先于默认种植土地', () => {
    const bagSeedLandTypes = { 1001: ['gold'] };
    assert.deepEqual(resolveSeedLandTypes(bagSeedLandTypes, 1001, ['red', 'normal']), ['gold']);
});

test('没有单独配置时使用默认种植土地', () => {
    assert.deepEqual(resolveSeedLandTypes({}, 1002, ['red', 'normal']), ['red', 'normal']);
});

test('单独配置与默认都为空时视为不限制', () => {
    assert.equal(resolveSeedLandTypes({}, 1003, []), null);
    assert.equal(resolveSeedLandTypes({}, 1003, undefined), null);
});

test('勾满全部土地类型等于不限制', () => {
    const all = ['blue-crystal', 'purple-gold', 'gold', 'black', 'red', 'normal'];
    assert.equal(resolveSeedLandTypes({}, 1004, all), null);
});

test('默认土地类型过滤非法值，全非法时为空', () => {
    assert.deepEqual(normalizeBagSeedDefaultLandTypes(['gold', 'unknown', 'red', 'gold']), ['gold', 'red']);
    assert.deepEqual(normalizeBagSeedDefaultLandTypes(['unknown']), []);
    assert.deepEqual(normalizeBagSeedDefaultLandTypes(undefined), []);
    assert.deepEqual(normalizeBagSeedDefaultLandTypes(['blue-crystal', 'purple-gold', 'gold', 'black', 'red', 'normal']), []);
});
