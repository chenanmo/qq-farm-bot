const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRanchSetting, RANCH_AUTOMATION_DEFAULTS } = require('../dist/config/ranch-automation');

test('牧场养殖策略支持 book_priority（图鉴优先），非法值仍被拒绝', () => {
    assert.equal(normalizeRanchSetting('ranch_strategy', 'book_priority'), 'book_priority');
    assert.throws(() => normalizeRanchSetting('ranch_strategy', 'unknown'), /有效的养殖策略/);
});


const path = require('node:path');
const animals = require('../src/gameConfig/ranch/MCAnimalConfig.json');

function animalByProductId(id) {
    return animals.find(a => a.id === id);
}

function mockBookRpc(normalReply) {
    const transportPath = require.resolve('../dist/services/ranch/transport');
    const bookPath = require.resolve('../dist/services/ranch/book');
    delete require.cache[bookPath];
    require.cache[transportPath] = {
        exports: {
            inScene: async fn => fn(),
            rpc: async (route) => {
                if (route === 'book') return normalReply;
                throw new Error('unexpected rpc: ' + route);
            },
        },
    };
    return require('../dist/services/ranch/book');
}

test('巨无霸图鉴目标跳过没有巨大化的鸡，并分别返回窝/棚目标', async () => {
    const chicken = animalByProductId(60001);
    const duck = animalByProductId(60002);
    const sheep = animalByProductId(70001);
    const normal = {
        type: 101,
        list: [
            { fruit_id: chicken.product_item.id, giant: { unlocked: false } },
            { fruit_id: duck.product_item.id, giant: { unlocked: false } },
            { fruit_id: sheep.product_item.id, giant: { unlocked: false } },
        ],
    };
    const book = mockBookRpc(normal);
    const entries = await book.ensureGiantTargets(true);
    assert.equal(entries.some(row => row.animalId === chicken.id), false, '鸡没有巨大化，不应成为图鉴目标');
    assert.equal(await book.getBookTargetAnimalId('窝'), duck.id);
    assert.equal(await book.getBookTargetAnimalId('棚'), sheep.id);
    assert.equal(await book.getBookTargetAnimalId(), duck.id);
    assert.deepEqual(await book.getBookTargetAnimalIds('窝'), [duck.id]);
    assert.deepEqual(await book.getBookTargetAnimalIds('棚'), [sheep.id]);
    assert.deepEqual(await book.getBookTargetAnimalIds(), [duck.id, sheep.id]);
});

test('窝/棚各自的巨无霸图鉴目标全部解锁后返回 null', async () => {
    const duck = animalByProductId(60002);
    const sheep = animalByProductId(70001);
    const book = mockBookRpc({
        type: 101,
        list: [
            { fruit_id: duck.product_item.id, giant: { unlocked: true, tier: 4 } },
            { fruit_id: sheep.product_item.id, giant: { unlocked: true, tier: 4 } },
        ],
    });
    assert.equal(await book.getBookTargetAnimalId('窝'), null);
    assert.equal(await book.getBookTargetAnimalId('棚'), null);
});

test('巨无霸图鉴按最终等级判定：已点亮低等级仍继续刷，达到 4 级巨无霸才算完成', async () => {
    const duck = animalByProductId(60002);
    const goose = animalByProductId(60003);
    const sheep = animalByProductId(70001);
    const book = mockBookRpc({
        type: 101,
        list: [
            { fruit_id: duck.product_item.id, giant: { unlocked: true, tier: 3 } },
            { fruit_id: goose.product_item.id, giant: { unlocked: true, tier: 2 } },
            { fruit_id: sheep.product_item.id, giant: { unlocked: true, tier: 4 } },
        ],
    });
    assert.equal(await book.getBookTargetAnimalId('窝'), duck.id);
    assert.deepEqual(await book.getBookTargetAnimalIds('窝'), [duck.id, goose.id]);
    assert.deepEqual(await book.getBookTargetAnimalIds('棚'), []);
});
