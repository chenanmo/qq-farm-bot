const test = require('node:test');
const assert = require('node:assert/strict');
const { beforeEach, after } = require('node:test');

const axios = require('axios').default;
const {
    getEnhancedCode,
    listEnhancedAccounts,
    testEnhancedConnection,
    normalizeEnhancedBaseUrl,
    resetEnhancedState,
    EnhancedError,
    ENHANCED_TARGET_APP_ID,
} = require('../dist/services/wx-login/enhanced-provider');
const { maskLoginSettings } = require('../dist/models/store/global-config');

const originalRequest = axios.request;

function stubAxios(handler) {
    axios.request = async (config) => handler(config);
}

beforeEach(() => {
    resetEnhancedState();
    axios.request = originalRequest;
});

after(() => {
    axios.request = originalRequest;
});

function ok(data, headers = {}) {
    return { status: 200, data, headers };
}

test('协议取码：POST /wxapp/getCode，带 Bearer 与 ref/app_id', async () => {
    const calls = [];
    stubAxios((config) => {
        calls.push(config);
        return ok({ code: 0, msg: 'success', data: { openid: 'openid-1', result: { code: 'WXCODE', errMsg: 'login:ok' } } });
    });
    const result = await getEnhancedCode({
        baseUrl: 'http://192.168.1.10:8000/',
        protocolToken: 'protocol-token',
        ref: '1',
        appId: ENHANCED_TARGET_APP_ID,
    });
    assert.deepEqual(result, { code: 'WXCODE', openid: 'openid-1' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://192.168.1.10:8000/wxapp/getCode');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer protocol-token');
    assert.deepEqual(calls[0].data, { ref: '1', app_id: ENHANCED_TARGET_APP_ID });
});

test('未配置 protocol token 时回退 /integration/actions/get-code', async () => {
    const calls = [];
    stubAxios((config) => {
        calls.push(config);
        return ok({ code: 0, data: { account_id: 7, result: { code: 'INT-CODE' } } });
    });
    const result = await getEnhancedCode({
        baseUrl: 'http://enhanced.local:8000',
        integrationToken: 'integration-token',
        ref: 'openid-x',
    });
    assert.equal(result.code, 'INT-CODE');
    assert.equal(calls[0].url, 'http://enhanced.local:8000/integration/actions/get-code');
    assert.equal(calls[0].headers.Authorization, 'Bearer integration-token');
});

test('状态码映射为中文提示', async () => {
    const cases = [
        [401, /令牌无效/],
        [403, /拒绝了该请求/],
        [404, /找不到该账号/],
        [409, /需要重新扫码/],
        [429, /本地限流/],
        [502, /上游未返回 code/],
        [503, /集成接口未启用/],
    ];
    for (const [status, pattern] of cases) {
        resetEnhancedState();
        stubAxios(() => ({ status, data: {}, headers: {} }));
        await assert.rejects(
            () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: `r${status}` }),
            pattern,
        );
    }
});

test('429 读取 Retry-After 并提示秒数', async () => {
    stubAxios(() => ({ status: 429, data: {}, headers: { 'retry-after': '7' } }));
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'r429' }),
        /请 7 秒后重试/,
    );
});

test('非 JSON 响应给出明确提示', async () => {
    stubAxios(() => ok('<html>bad gateway</html>'));
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'r-html' }),
        /非 JSON/,
    );
});

test('信封 code !== 0 时展示 msg', async () => {
    stubAxios(() => ok({ code: 10002, msg: '账号未授权运行时权限' }));
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'r-code' }),
        /账号未授权运行时权限/,
    );
});

test('信封成功但缺少 code 时提示未返回 code', async () => {
    stubAxios(() => ok({ code: 0, data: { result: {} } }));
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'r-empty' }),
        /未返回 code/,
    );
});

test('网络错误/超时映射为无法连接', async () => {
    stubAxios(() => { throw new Error('timeout of 15000ms exceeded'); });
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'r-timeout' }),
        /无法连接 Enhanced/,
    );
});

test('地址规范化：去尾斜杠、只允许 http(s)', () => {
    assert.equal(normalizeEnhancedBaseUrl(' http://a.local:8000/// '), 'http://a.local:8000');
    assert.equal(normalizeEnhancedBaseUrl('https://a.local'), 'https://a.local');
    assert.throws(() => normalizeEnhancedBaseUrl('ftp://a.local'), /只支持 http 或 https/);
    assert.throws(() => normalizeEnhancedBaseUrl('a.local:8000'), /格式无效/);
    assert.throws(() => normalizeEnhancedBaseUrl(''), /未配置 Enhanced 地址/);
});

test('同一 ref 并发请求单飞，只发一次上游请求', async () => {
    let resolveRequest;
    let requestCount = 0;
    stubAxios(() => {
        requestCount++;
        return new Promise((resolve) => {
            resolveRequest = () => resolve(ok({ code: 0, data: { result: { code: 'SINGLE' } } }));
        });
    });
    const options = { baseUrl: 'http://e.local', protocolToken: 't', ref: 'same-ref' };
    const first = getEnhancedCode(options);
    const second = getEnhancedCode(options);
    await new Promise(resolve => setImmediate(resolve));
    resolveRequest();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(requestCount, 1);
    assert.equal(a.code, 'SINGLE');
    assert.equal(b.code, 'SINGLE');
});

test('同一 ref 最小间隔限速', async () => {
    stubAxios(() => ok({ code: 0, data: { result: { code: 'C1' } } }));
    await getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'rate-ref', minIntervalMs: 3000 });
    await assert.rejects(
        () => getEnhancedCode({ baseUrl: 'http://e.local', protocolToken: 't', ref: 'rate-ref', minIntervalMs: 3000 }),
        (error) => error instanceof EnhancedError && error.status === 429 && /取码过于频繁/.test(error.message),
    );
});

test('账号列表代理与 integration token 缺失提示', async () => {
    stubAxios(() => ok({ code: 0, data: { items: [{ id: 1, display_name: '账号一', status: 'alive', remark: 'r', openid_masked: 'o***1' }], count: 1 } }));
    const result = await listEnhancedAccounts({ baseUrl: 'http://e.local', integrationToken: 'it' });
    assert.equal(result.count, 1);
    assert.equal(result.items[0].id, 1);
    assert.equal(result.items[0].display_name, '账号一');

    await assert.rejects(
        () => listEnhancedAccounts({ baseUrl: 'http://e.local', integrationToken: '' }),
        /未配置 integration token/,
    );
});

test('测试连接：有 token 读账号列表，无 token 探测 /health', async () => {
    const calls = [];
    stubAxios((config) => {
        calls.push(config.url);
        if (String(config.url).endsWith('/integration/accounts'))
            return ok({ code: 0, data: { items: [{ id: 1 }], count: 1 } });
        return ok({ status: 'ok' });
    });
    const withToken = await testEnhancedConnection({ baseUrl: 'http://e.local', token: 'it' });
    assert.match(withToken.message, /1 个/);
    const withoutToken = await testEnhancedConnection({ baseUrl: 'http://e.local' });
    assert.match(withoutToken.message, /连接成功/);
    assert.deepEqual(calls, ['http://e.local/integration/accounts', 'http://e.local/health']);
});

test('返回前端时令牌脱敏且不包含明文', () => {
    const settings = {
        wechatQrLogin: true,
        qqQrLogin: false,
        napCatEndpoint: '',
        napCatSignature: '',
        enhancedEnabled: true,
        enhancedBaseUrl: 'http://e.local',
        enhancedProtocolToken: 'secret-protocol',
        enhancedIntegrationToken: 'secret-integration',
        enhancedRef: '1',
    };
    const masked = maskLoginSettings(settings);
    assert.equal(masked.enhancedProtocolToken, '********');
    assert.equal(masked.enhancedIntegrationToken, '********');
    assert.ok(!JSON.stringify(masked).includes('secret-'));
    assert.equal(masked.enhancedBaseUrl, 'http://e.local');
});

test('yyb 扫码：建码、轮询、确认与取消走 /wx/qrcodeauth', async () => {
    const {
        createEnhancedQr,
        pollEnhancedQr,
        confirmEnhancedQr,
        cancelEnhancedQr,
    } = require('../dist/services/wx-login/enhanced-provider');
    const calls = [];
    stubAxios((config) => {
        calls.push({ url: config.url, method: config.method, auth: config.headers.Authorization, data: config.data });
        if (config.url.endsWith('/wx/qrcodeauth?as_base64=true'))
            return ok({ code: 0, data: { session_id: 'sid-1', status: 'pending', image_base64: 'data:image/jpeg;base64,AAAA', product: 'appstore' } });
        if (config.url.endsWith('/sid-1/poll'))
            return ok({ code: 0, data: { status: 'authorized' } });
        if (config.url.endsWith('/sid-1/confirm'))
            return ok({ code: 0, data: { id: 9, openid: 'oid-9', nickname: '账号九', status: 'alive' } });
        return ok({ code: 0, data: { status: 'cancelled' } });
    });

    const qr = await createEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt' });
    assert.equal(qr.sessionId, 'sid-1');
    assert.match(qr.imageBase64, /^data:image\/jpeg/);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].auth, 'Bearer pt');
    assert.deepEqual(calls[0].data, { product: 'pcmgr' }, 'yyb 建码默认走 pcmgr，避开 appstore 回调 403');

    const polled = await pollEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-1' });
    assert.equal(polled.status, 'authorized');

    const account = await confirmEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-1' });
    assert.deepEqual(account, { id: '9', openid: 'oid-9', nickname: '账号九', status: 'alive' });

    await cancelEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-1' });
    assert.ok(calls.some(call => call.url.endsWith('/sid-1/cancel')));
});

test('yyb 扫码会话失效给出重新获取二维码提示', async () => {
    const { pollEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ({ status: 404, data: { code: 404, msg: 'qr session not found' }, headers: {} }));
    await assert.rejects(
        () => pollEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'gone' }),
        /扫码会话已失效/,
    );
});

test('yyb 建码缺少 image_base64 时由后端带令牌拉 image_url', async () => {
    const { createEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    const calls = [];
    stubAxios((config) => {
        calls.push({ url: String(config.url), auth: config.headers?.Authorization, responseType: config.responseType });
        if (String(config.url).includes('/wx/qrcodeauth?as_base64=true'))
            return ok({ code: 0, data: { session_id: 'sid-2', status: 'pending', image_url: '/wx/qrcodeauth/sid-2/image' } });
        if (String(config.url).endsWith('/wx/qrcodeauth/sid-2/image'))
            return { status: 200, data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), headers: { 'content-type': 'image/jpeg' } };
        return { status: 404, data: {}, headers: {} };
    });
    const qr = await createEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt' });
    assert.equal(qr.sessionId, 'sid-2');
    assert.match(qr.imageBase64, /^data:image\/jpeg;base64,/);
    const imageCall = calls.find(call => call.url.endsWith('/sid-2/image'));
    assert.equal(imageCall.auth, 'Bearer pt');
    assert.equal(imageCall.responseType, 'arraybuffer');
});

test('yyb 建码既无内联图片也无 image_url 时提示返回字段', async () => {
    const { createEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ok({ code: 0, data: { session_id: 'sid-3', status: 'pending', qr: 'unknown-field' } }));
    await assert.rejects(
        () => createEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt' }),
        /返回字段：session_id,status,qr/,
    );
});

test('yyb 建码支持选择扫码渠道', async () => {
    const { createEnhancedQr, ENHANCED_QR_PRODUCTS, isEnhancedQrProduct } = require('../dist/services/wx-login/enhanced-provider');
    assert.deepEqual(ENHANCED_QR_PRODUCTS.map(item => item.id), ['pcmgr', 'appstore', 'gameassist', 'ldplayer', 'qbbrowser']);
    assert.equal(isEnhancedQrProduct('appstore'), true);
    assert.equal(isEnhancedQrProduct('unknown'), false);
    const calls = [];
    stubAxios((config) => {
        calls.push(config);
        return ok({ code: 0, data: { session_id: 'sid-p', status: 'pending', image_base64: 'data:image/jpeg;base64,AAAA', product: 'appstore' } });
    });
    const qr = await createEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', product: 'appstore' });
    assert.deepEqual(calls[0].data, { product: 'appstore' });
    assert.equal(qr.product, 'appstore');
});

test('Enhanced v0.3.21+ 扫码回调失败 422：透出原因并提示重新获取二维码', async () => {
    const { pollEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ({
        status: 422,
        data: {
            code: 422,
            msg: '应用宝授权回调失败（HTTP 403）：回调请求被拒绝（设备标识无效或未登记），账号未保存',
            data: { stage: 'appstore_oauth_callback', retryable: false },
        },
        headers: {},
    }));
    await assert.rejects(
        () => pollEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-cb' }),
        /回调请求被拒绝.*重新获取二维码/,
    );
});

test('Enhanced v0.3.22 建码 502：透出设备登记等具体原因', async () => {
    const { createEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ({
        status: 502,
        data: { code: 502, msg: '登记应用宝设备 guid 失败: subscribe 握手被拒' },
        headers: {},
    }));
    await assert.rejects(
        () => createEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt' }),
        /登记应用宝设备 guid 失败/,
    );
});

test('yyb 扫码确认后轮询返回 confirmed 归一为 authorized', async () => {
    const { pollEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ok({ code: 0, data: { status: 'confirmed' } }));
    const result = await pollEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-ok' });
    assert.equal(result.status, 'authorized');
});

test('yyb 确认 409 buffer not ready：提示稍后重试或重新获取二维码', async () => {
    const { confirmEnhancedQr } = require('../dist/services/wx-login/enhanced-provider');
    stubAxios(() => ({
        status: 409,
        data: { code: 409, msg: 'buffer not ready: 地区代理授权尚未完成' },
        headers: {},
    }));
    await assert.rejects(
        () => confirmEnhancedQr({ baseUrl: 'http://e.local', protocolToken: 'pt', sessionId: 'sid-buf' }),
        /授权确认未完成.*重新获取二维码/,
    );
});
