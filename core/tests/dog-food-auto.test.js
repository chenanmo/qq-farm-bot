const assert = require('node:assert/strict');
const test = require('node:test');

const SERVICE_PATH = require.resolve('../dist/services/dog-food-auto');
const PETS_PATH = require.resolve('../dist/services/pets');
const MALL_PATH = require.resolve('../dist/services/mall');
const STORE_PATH = require.resolve('../dist/models/store');

function stub(modulePath, exports) {
    require.cache[modulePath] = {
        id: modulePath,
        filename: modulePath,
        loaded: true,
        exports,
    };
}

function load(options) {
    delete require.cache[SERVICE_PATH];
    const calls = { fed: [], bought: [], petInfo: 0 };
    const info = { activeDogId: 90021, ...options.info };
    const afterBuyInfo = options.afterBuyInfo ? { activeDogId: 90021, ...options.afterBuyInfo } : null;
    let petInfoCount = 0;
    stub(PETS_PATH, {
        getPetInfo: async () => {
            petInfoCount += 1;
            calls.petInfo = petInfoCount;
            return petInfoCount > 1 && afterBuyInfo ? afterBuyInfo : info;
        },
        useDogFood: async (itemId, count) => {
            calls.fed.push([Number(itemId), Number(count)]);
            return { protectDuration: options.afterFeedDuration ?? 3 * 86400 };
        },
    });
    stub(MALL_PATH, {
        getMallGoodsList: async () => options.goods || [],
        purchaseMallGoods: async (goodsId, count) => {
            calls.bought.push([Number(goodsId), Number(count)]);
            return {};
        },
    });
    stub(STORE_PATH, {
        isAutomationOn: (key) => (
            key === 'pet_food_auto_buy' ? options.autoBuy === true
                : key === 'pet_food_auto_feed' ? options.autoFeed === true
                    : false
        ),
    });
    return { service: require(SERVICE_PATH), calls };
}

function food(id, count = 1) {
    return { id, name: `${id}狗粮`, count };
}

function pack(overrides = {}) {
    return {
        goods_id: '1006',
        name: '狗粮礼包',
        price: { id: '1002', count: '33' },
        ad_only: false,
        share: null,
        ...overrides,
    };
}

test('两个开关都关闭时不做任何请求', async () => {
    const { service, calls } = load({ info: { protectDuration: 0, foods: [] } });
    assert.deepEqual(await service.checkDogFoodAutomation(), { skipped: 'off' });
    assert.deepEqual(calls.fed, []);
    assert.deepEqual(calls.bought, []);
});

test('没有上场宠物时不投喂、不购买', async () => {
    const { service, calls } = load({
        autoBuy: true,
        autoFeed: true,
        info: { activeDogId: 0, protectDuration: 0, foods: [] },
        goods: [pack()],
    });
    assert.deepEqual(await service.checkDogFoodAutomation(), { skipped: 'no_active_dog', duration: 0 });
    assert.deepEqual(calls.fed, []);
    assert.deepEqual(calls.bought, []);
});

test('狗粮剩余不少于 2 天时不投喂、不购买', async () => {
    const { service, calls } = load({ autoBuy: true, autoFeed: true, info: { protectDuration: 3 * 86400, foods: [] } });
    assert.deepEqual(await service.checkDogFoodAutomation(), { skipped: 'enough', duration: 3 * 86400 });
    assert.deepEqual(calls.fed, []);
    assert.deepEqual(calls.bought, []);
});

test('自动投喂优先使用 1 天狗粮，只使用一份', async () => {
    const { service, calls } = load({
        autoFeed: true,
        info: { protectDuration: 86400, foods: [food(90005, 2), food(90004, 1), food(90006, 1)] },
    });
    const result = await service.checkDogFoodAutomation();
    assert.equal(result.fed, true);
    assert.deepEqual(calls.fed, [[90004, 1]]);
});

test('没有 1 天狗粮时依次使用 3 天，再退到 5 天', async () => {
    const first = load({ autoFeed: true, info: { protectDuration: 86400, foods: [food(90006, 1)] } });
    await first.service.checkDogFoodAutomation();
    assert.deepEqual(first.calls.fed, [[90006, 1]]);

    const second = load({ autoFeed: true, info: { protectDuration: 86400, foods: [food(90005, 1), food(90006, 1)] } });
    await second.service.checkDogFoodAutomation();
    assert.deepEqual(second.calls.fed, [[90005, 1]]);
});

test('30 分钟内不重复投喂或购买', async () => {
    const { service, calls } = load({
        autoFeed: true,
        info: { protectDuration: 86400, foods: [food(90004, 2)] },
    });
    await service.checkDogFoodAutomation();
    assert.deepEqual(calls.fed, [[90004, 1]]);
    assert.deepEqual(await service.checkDogFoodAutomation(), { skipped: 'recent_action' });
    assert.deepEqual(calls.fed, [[90004, 1]]);
});

test('只开自动投喂且没有狗粮时，不购买也不投喂', async () => {
    const { service, calls } = load({ autoFeed: true, info: { protectDuration: 0, foods: [] }, goods: [pack()] });
    assert.deepEqual(await service.checkDogFoodAutomation(), { skipped: 'no_food', duration: 0 });
    assert.deepEqual(calls.fed, []);
    assert.deepEqual(calls.bought, []);
});

test('自动购买+投喂：没有狗粮时先买 33 点券礼包再投喂', async () => {
    const { service, calls } = load({
        autoBuy: true,
        autoFeed: true,
        info: { protectDuration: 0, foods: [] },
        afterBuyInfo: { protectDuration: 0, foods: [food(90004, 1), food(90005, 1), food(90006, 1)] },
        goods: [pack()],
    });
    const result = await service.checkDogFoodAutomation();
    assert.equal(result.bought, true);
    assert.equal(result.fed, true);
    assert.deepEqual(calls.bought, [[1006, 1]]);
    assert.deepEqual(calls.fed, [[90004, 1]]);
});

test('只开自动购买：没有狗粮时买礼包，但不投喂', async () => {
    const { service, calls } = load({
        autoBuy: true,
        info: { protectDuration: 0, foods: [] },
        goods: [pack()],
    });
    const result = await service.checkDogFoodAutomation();
    assert.equal(result.bought, true);
    assert.deepEqual(calls.bought, [[1006, 1]]);
    assert.deepEqual(calls.fed, []);
});

test('背包已有狗粮时不重复购买', async () => {
    const { service, calls } = load({
        autoBuy: true,
        info: { protectDuration: 86400, foods: [food(90004, 1)] },
        goods: [pack()],
    });
    await service.checkDogFoodAutomation();
    assert.deepEqual(calls.bought, []);
    assert.deepEqual(calls.fed, []);
});

test('狗粮礼包价格不是 33 点券时不购买', async () => {
    const { service, calls } = load({
        autoBuy: true,
        info: { protectDuration: 0, foods: [] },
        goods: [pack({ price: { id: '1002', count: '34' } })],
    });
    const result = await service.checkDogFoodAutomation();
    assert.equal(result.skipped, 'buy_failed');
    assert.deepEqual(calls.bought, []);
});
