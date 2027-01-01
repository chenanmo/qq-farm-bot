const assert = require('node:assert/strict');
const test = require('node:test');
const { selectAnimal } = require('../dist/services/ranch/automation');
const animals = require('../src/gameConfig/ranch/MCAnimalConfig.json');
const goodsConfig = require('../src/gameConfig/Goods.json');

function good(itemId, available = true) {
    const cfg = animals.find(a => a.id === itemId);
    const shopGood = goodsConfig.find(g => Number(g.shop_id) === 5 && Number(g.item_id) === itemId);
    return {
        id: String(shopGood ? shopGood.id : 10000 + itemId),
        available,
        animal: cfg,
        price: { id: 1007, count: '1000' },
        reward: { id: itemId, count: '1' },
        maxCount: 99,
        remaining: null,
    };
}

const settings = { ranch_strategy: 'book_priority', ranch_coop_animal: 0, ranch_shed_animal: 0 };

test('图鉴优先跳过当前买不到的图鉴目标，并回退到可购买且有巨大化的动物', () => {
    const goods = [good(60016, false), good(60015, true), good(60001, true)];
    assert.equal(selectAnimal(goods, settings, 1, [60016, 60015]).animal.id, 60015);
});

test('图鉴目标可购买时仍优先图鉴目标', () => {
    const goods = [good(60016, true), good(60015, true)];
    assert.equal(selectAnimal(goods, settings, 1, [60016, 60015]).animal.id, 60016);
});

test('图鉴目标全部不可购买时不会回退购买没有巨大化的鸡', () => {
    const goods = [good(60016, false), good(60001, true)];
    assert.equal(selectAnimal(goods, settings, 1, [60016]), undefined);
});
