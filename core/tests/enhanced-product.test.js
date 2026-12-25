const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 登录设置会落盘到数据目录；测试用独立临时目录，避免污染真实配置。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhanced-product-'));
process.env.FARM_DATA_DIR = dataDir;

const axios = require('axios').default;
const express = require('express');
const store = require('../dist/models/store');
const { mountWxLoginRoutes } = require('../dist/controllers/admin/wx-login-routes');
const { ENHANCED_QR_PRODUCT } = require('../dist/services/wx-login/enhanced-provider');

const originalRequest = axios.request;

function stubAxios(handler) {
    axios.request = async (config) => handler(config);
}

function ok(data, headers = {}) {
    return { status: 200, data, headers };
}

test.after(() => {
    axios.request = originalRequest;
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('登录设置默认渠道为 pcmgr，非法值回落默认', () => {
    assert.equal(store.getLoginSettings().enhancedProduct, 'pcmgr');
    assert.equal(store.getLoginSettings().enhancedProduct, ENHANCED_QR_PRODUCT);
    // 白名单归一：trim + 小写；白名单外的值回落默认。
    assert.equal(store.setLoginSettings({ enhancedProduct: 'APPSTORE ' }).enhancedProduct, 'appstore');
    assert.equal(store.setLoginSettings({ enhancedProduct: 'bogus' }).enhancedProduct, 'pcmgr');
    assert.equal(store.setLoginSettings({ enhancedProduct: '' }).enhancedProduct, 'pcmgr');
    assert.equal(store.setLoginSettings({ enhancedProduct: 'qbbrowser' }).enhancedProduct, 'qbbrowser');
});

test('切换渠道只更新 enhancedProduct，不冲掉令牌与其它设置', () => {
    store.setLoginSettings({
        enhancedEnabled: true,
        enhancedBaseUrl: 'http://e.local',
        enhancedProtocolToken: 'secret-protocol',
        enhancedIntegrationToken: 'secret-integration',
        enhancedRef: '42',
        enhancedProduct: 'ldplayer',
    });
    store.setLoginSettings({ enhancedProduct: 'gameassist' });
    const settings = store.getLoginSettings();
    assert.equal(settings.enhancedProduct, 'gameassist');
    assert.equal(settings.enhancedProtocolToken, 'secret-protocol');
    assert.equal(settings.enhancedIntegrationToken, 'secret-integration');
    assert.equal(settings.enhancedRef, '42');
    assert.equal(settings.enhancedEnabled, true);
    assert.equal(settings.enhancedBaseUrl, 'http://e.local');
});

test('渠道选择落盘后重新加载仍保留', () => {
    store.setLoginSettings({ enhancedProduct: 'ldplayer' });
    for (const key of Object.keys(require.cache)) delete require.cache[key];
    const reloaded = require('../dist/models/store');
    assert.equal(reloaded.getLoginSettings().enhancedProduct, 'ldplayer');
});

function makeCtx() {
    return { tokens: new Set(['test-token']), app: null, server: null, io: null, provider: null };
}

function makeApp() {
    const app = express();
    app.use(express.json());
    mountWxLoginRoutes(app, makeCtx());
    return app;
}

const AUTH = { 'x-admin-token': 'test-token' };

async function withServer(app, task) {
    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    try {
        return await task(`http://127.0.0.1:${port}`);
    } finally {
        server.close();
    }
}

test('保存端点校验渠道并写入登录设置', async () => {
    const app = makeApp();
    await withServer(app, async (base) => {
        const res = await fetch(`${base}/api/wx-login/enhanced/product`, {
            method: 'POST',
            headers: { ...AUTH, 'Content-Type': 'application/json' },
            body: JSON.stringify({ product: 'appstore' }),
        });
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.ok, true);
        assert.equal(body.data.product, 'appstore');
        assert.equal(store.getLoginSettings().enhancedProduct, 'appstore');

        const bad = await fetch(`${base}/api/wx-login/enhanced/product`, {
            method: 'POST',
            headers: { ...AUTH, 'Content-Type': 'application/json' },
            body: JSON.stringify({ product: 'bogus' }),
        });
        assert.equal(bad.status, 400);
        const missing = await fetch(`${base}/api/wx-login/enhanced/product`, {
            method: 'POST',
            headers: { ...AUTH, 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(missing.status, 400);
    });
});

test('products 返回保存的渠道作为 default_product', async () => {
    store.setLoginSettings({ enhancedProduct: 'qbbrowser' });
    const app = makeApp();
    await withServer(app, async (base) => {
        const res = await fetch(`${base}/api/wx-login/enhanced/products`, { headers: AUTH });
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.data.default_product, 'qbbrowser');
        assert.deepEqual(body.data.products.map(item => item.id), ['pcmgr', 'appstore', 'gameassist', 'ldplayer', 'qbbrowser']);
    });
});

test('建码未传 product 回落保存的渠道，传了则用传入值且不改动设置', async () => {
    store.setLoginSettings({
        enhancedEnabled: true,
        enhancedBaseUrl: 'http://e.local',
        enhancedProtocolToken: 'pt',
        enhancedProduct: 'appstore',
    });
    const calls = [];
    stubAxios((config) => {
        calls.push(config);
        return ok({ code: 0, data: { session_id: 'sid-p', status: 'pending', image_base64: 'data:image/jpeg;base64,AAAA' } });
    });
    const app = makeApp();
    await withServer(app, async (base) => {
        const fallback = await fetch(`${base}/api/wx-login/enhanced/qr`, {
            method: 'POST',
            headers: { ...AUTH, 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(fallback.status, 200);
        assert.deepEqual(calls[calls.length - 1].data, { product: 'appstore' });

        const explicit = await fetch(`${base}/api/wx-login/enhanced/qr`, {
            method: 'POST',
            headers: { ...AUTH, 'Content-Type': 'application/json' },
            body: JSON.stringify({ product: 'qbbrowser' }),
        });
        assert.equal(explicit.status, 200);
        assert.deepEqual(calls[calls.length - 1].data, { product: 'qbbrowser' });
        assert.equal(store.getLoginSettings().enhancedProduct, 'appstore');
    });
});
