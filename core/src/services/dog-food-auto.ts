export {};
/**
 * 宠物狗粮自动购买 / 投喂。
 *
 * - 自动购买：狗粮剩余不足 2 天且背包没有可用狗粮时，从游戏商城购买「狗粮礼包」
 *   （goods_id=1006，33 点券），每次只买 1 份；购买失败进入 30 分钟冷却。
 * - 自动投喂：狗粮剩余不足 2 天时使用 1 份狗粮，优先级 1 天 > 3 天 > 5 天。
 *   如果背包没有狗粮且自动购买开启，会先买 1 份礼包，再投喂其中优先的狗粮。
 *
 * 每次检查最多执行一次投喂/购买；购买与投喂都走自动任务全局锁，避免和农场、
 * 好友、牧场操作并发。
 */

const { getPetInfo, useDogFood } = require('./pets');
const { getMallGoodsList, purchaseMallGoods } = require('./mall');
const { isAutomationOn } = require('../models/store');
const { toNum, log, logWarn, getSystemDateKey } = require('../utils/utils');

const FOOD_PACK_GOODS_ID = 1006;
const FOOD_PACK_PRICE_ITEM_ID = 1002;
const FOOD_PACK_PRICE = 33;
const LOW_FOOD_SECONDS = 2 * 24 * 60 * 60;
const FOOD_PRIORITY = [90004, 90005, 90006];
const BUY_COOLDOWN_MS = 30 * 60 * 1000;
// 登录检查和早上检查可能相隔很近（例如 07:45 登录），30 分钟内不重复购买/投喂。
const MIN_ACTION_GAP_MS = 30 * 60 * 1000;

let running = false;
let lastBuyAttemptAt = 0;
let lastBuyAttemptDate = '';
let lastActionAt = 0;

function num(value: any): number {
    const parsed = Number(toNum(value));
    return Number.isFinite(parsed) ? parsed : 0;
}

function pickFood(foods: any[]): any | null {
    for (const itemId of FOOD_PRIORITY) {
        const item = (Array.isArray(foods) ? foods : []).find((entry: any) => (
            num(entry?.id) === itemId && num(entry?.count) > 0
        ));
        if (item) return item;
    }
    return null;
}

function isFoodPack(good: any): boolean {
    if (!good) return false;
    if (num(good.goods_id) === FOOD_PACK_GOODS_ID) return true;
    // goods_id 变更时的兜底：名称是狗粮礼包，价格是 33 点券。
    return String(good.name || '').includes('狗粮')
        && num(good.price?.id) === FOOD_PACK_PRICE_ITEM_ID
        && num(good.price?.count) === FOOD_PACK_PRICE;
}

async function buyFoodPack(): Promise<boolean> {
    const goods: any[] = await getMallGoodsList(1);
    const pack = goods.find(isFoodPack);
    if (!pack) {
        logWarn('宠物', '商城未找到狗粮礼包（goods_id=1006 / 33 点券），跳过自动购买', {
            module: 'dog', event: '自动购买狗粮', result: 'none',
        });
        return false;
    }
    const goodsId = num(pack.goods_id);
    const priceId = num(pack.price?.id);
    const priceCount = num(pack.price?.count);
    if (priceId !== FOOD_PACK_PRICE_ITEM_ID || priceCount !== FOOD_PACK_PRICE) {
        logWarn('宠物', `狗粮礼包价格已变化（${priceCount} / 货币${priceId || '未知'}），跳过自动购买`, {
            module: 'dog', event: '自动购买狗粮', result: 'none', goodsId, priceId, priceCount,
        });
        return false;
    }
    if (pack.ad_only || pack.share?.share_only) {
        logWarn('宠物', '狗粮礼包当前需要看广告/分享，无法自动购买', {
            module: 'dog', event: '自动购买狗粮', result: 'none', goodsId,
        });
        return false;
    }
    await purchaseMallGoods(goodsId, 1);
    log('宠物', `狗粮不足，已自动购买狗粮礼包 x1（${priceCount} 点券）`, {
        module: 'dog', event: '自动购买狗粮', result: 'ok', goodsId, priceCount,
    });
    return true;
}

function canAttemptBuy(): boolean {
    const today = getSystemDateKey();
    return lastBuyAttemptDate !== today || Date.now() - lastBuyAttemptAt >= BUY_COOLDOWN_MS;
}

function markBuyAttempt(): void {
    lastBuyAttemptAt = Date.now();
    lastBuyAttemptDate = getSystemDateKey();
}

async function checkDogFoodAutomation(options: any = {}): Promise<any> {
    if (running) return { skipped: 'running' };
    const autoBuy: boolean = options.autoBuy ?? isAutomationOn('pet_food_auto_buy');
    const autoFeed: boolean = options.autoFeed ?? isAutomationOn('pet_food_auto_feed');
    if (!autoBuy && !autoFeed) return { skipped: 'off' };

    running = true;
    try {
        if (lastActionAt > 0 && Date.now() - lastActionAt < MIN_ACTION_GAP_MS) {
            return { skipped: 'recent_action' };
        }
        let info: any = await getPetInfo();
        // 没有上场宠物时狗粮没有消费方，避免反复购买/投喂。
        if (!num(info?.activeDogId)) return { skipped: 'no_active_dog', duration: 0 };
        let duration: number = Math.max(0, num(info?.protectDuration));
        if (duration >= LOW_FOOD_SECONDS) return { skipped: 'enough', duration };

        let food: any = pickFood(info?.foods);
        if (autoFeed && food) {
            const used: any = await useDogFood(food.id, 1);
            lastActionAt = Date.now();
            log('宠物', `狗粮不足 2 天，已自动投喂${food.name || `狗粮#${food.id}`} x1`, {
                module: 'dog', event: '自动投喂狗粮', result: 'ok', itemId: food.id, durationBefore: duration,
            });
            return { fed: true, itemId: food.id, durationBefore: duration, durationAfter: num(used?.protectDuration) };
        }

        if (autoBuy && !food) {
            if (!canAttemptBuy()) return { skipped: 'buy_cooldown', duration };
            markBuyAttempt();
            const bought: boolean = await buyFoodPack();
            if (!bought) return { skipped: 'buy_failed', duration };
            lastActionAt = Date.now();
            if (!autoFeed) return { bought: true, duration };

            // 购买后礼包里的 1/3/5 天狗粮会进入背包，重新读取后投喂优先的一种。
            info = await getPetInfo();
            duration = Math.max(0, num(info?.protectDuration));
            if (duration >= LOW_FOOD_SECONDS) return { bought: true, duration };
            food = pickFood(info?.foods);
            if (!food) return { bought: true, skipped: 'no_food_after_buy', duration };
            const used: any = await useDogFood(food.id, 1);
            lastActionAt = Date.now();
            log('宠物', `狗粮不足 2 天，已自动投喂${food.name || `狗粮#${food.id}`} x1`, {
                module: 'dog', event: '自动投喂狗粮', result: 'ok', itemId: food.id, durationBefore: duration,
            });
            return { bought: true, fed: true, itemId: food.id, durationBefore: duration, durationAfter: num(used?.protectDuration) };
        }

        return { skipped: autoFeed ? 'no_food' : 'no_action', duration };
    } catch (error: any) {
        logWarn('宠物', `狗粮自动购买/投喂失败：${error?.message || error}`, {
            module: 'dog', event: '狗粮自动化', result: 'error',
        });
        return { skipped: 'error', error: String(error?.message || error) };
    } finally {
        running = false;
    }
}

module.exports = {
    FOOD_PACK_GOODS_ID,
    FOOD_PACK_PRICE_ITEM_ID,
    FOOD_PACK_PRICE,
    LOW_FOOD_SECONDS,
    FOOD_PRIORITY,
    BUY_COOLDOWN_MS,
    pickFood,
    isFoodPack,
    checkDogFoodAutomation,
};
