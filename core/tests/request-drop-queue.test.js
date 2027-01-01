const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const test = require('node:test');
const { loadProto, types } = require('../dist/utils/proto');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, timeoutMs = 1000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
        await wait(5);
    }
}

function harness() {
    const filename = path.resolve(__dirname, '../dist/utils/network.js');
    const realRequire = createRequire(filename);
    const sockets = [];
    const tasks = new Map();
    let mono = 0;
    let wall = 100000;
    class Socket extends EventEmitter {
        static OPEN = 1;
        readyState = 1;
        sent = [];
        constructor(url, options) { super(); this.url = url; this.options = options; sockets.push(this); }
        send(buf) { this.sent.push(Buffer.from(buf)); }
        terminate() { this.terminated = true; this.emit('close', 1006); }
        close() { this.emit('close', 1000); }
    }
    const overrides = {
        ws: Socket,
        'node:perf_hooks': { performance: { now: () => mono } },
        '../services/scheduler': { createScheduler: () => ({
            setIntervalTask: (key, _ms, fn) => tasks.set(key, fn),
            setTimeoutTask: (key, ms, fn) => {
                if (key === 'business_pace') {
                    setTimeout(() => { mono += Math.max(1, Number(ms) || 1); fn(); }, 0);
                    return;
                }
                tasks.set(key, fn);
            },
            clear: key => tasks.delete(key), clearAll: () => tasks.clear(),
        }) },
        '../services/ace': { startAceRuntime() {}, stopAceRuntime() {}, getAceDiagnostics: () => ({}) },
        '../services/status': { updateStatusFromLogin() {}, updateStatusGold() {}, updateStatusLevel() {} },
        '../services/stats': { recordOperation() {} },
        '../services/level-forecast': { invalidateLandForecast() {} },
        './client-profile': { getClientVersion: () => 'test-version', getLoginDeviceInfo: () => ({}), isWechatPlatform: () => false },
        '../config/config': { CONFIG: { serverUrl: 'wss://example.invalid', platform: 'qq', os: 'Windows', heartbeatInterval: 25000, deviceInfo: {} } },
        './crypto-wasm': {
            bindUser() {}, getEncryptedInitInfo: () => '', getDiagnostics: () => ({}), destroyWasm() {},
            async encryptBuffer(buf) { await new Promise(resolve => setTimeout(resolve, 1)); return Buffer.from(buf); },
        },
        './utils': { toLong: Number, toNum: Number, log() {}, logWarn() {}, syncServerTime() {},
            getServerTimeSec: () => Math.floor(wall / 1000), formatDateKeyInTimeZone: realRequire('./utils').formatDateKeyInTimeZone,
            sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
    };
    const sandbox = {
        require: name => overrides[name] || realRequire(name), module: { exports: {} }, exports: {},
        Buffer, console: { warn() {} }, process: { ...process, env: { ...process.env } }, URL, URLSearchParams,
        Date: class extends Date { static now() { return wall; } }, setTimeout, clearTimeout,
    };
    vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}
        module.exports.__test = {
            connectOnline: () => {
                const socket = new WebSocket('wss://example.invalid');
                socket.readyState = 1;
                ws = socket;
                currentConnection = { id: 1, socket, phase: 'online', intentionalClose: false, finalized: false, loginInitialized: true, clientVersion: 'test-version' };
                userState.gid = 12345;
                userState.openId = 'TEST-OPENID';
                return socket;
            },
            send: (service, method, body, options) => sendMsgAsync(service, method, Buffer.from(body), options),
            resetDropState: () => resetRequestDropStateForTest(),
            onMessage: buf => handleMessage(buf),
            setHosted: value => { hosted = value; },
        };
    `, sandbox, { filename });
    function reply(socket, frame) {
        const request = types.GateMessage.decode(frame);
        const meta = {
            ...request.meta,
            message_type: 2,
            error_code: 0,
            error_message: '',
        };
        const response = types.GateMessage.encode(types.GateMessage.create({
            meta,
            body: Buffer.alloc(0),
            token: '',
        })).finish();
        replyHandler(response);
    }
    let replyHandler = () => {};
    return { api: sandbox.module.exports, socket: null, reply, connect() { this.socket = this.api.__test.connectOnline(); replyHandler = this.api.__test.onMessage; return this.socket; } };
}

const SERVICE = 'gamepb.testpb.TestService';

test('重复的同内容未完成请求被直接丢弃，完成后 key 释放可再次发送', async () => {
    await loadProto();
    const h = harness();
    const socket = h.connect();
    const first = h.api.__test.send(SERVICE, 'Same', 'same-body', { requestClass: 'farm' });
    await waitFor(() => socket.sent.length === 1);

    const duplicate = h.api.__test.send(SERVICE, 'Same', 'same-body', { requestClass: 'farm' });
    await assert.rejects(duplicate, error => error.code === 'REQUEST_DUPLICATE_DROPPED' && error.dropped === true);
    await wait(10);
    assert.equal(socket.sent.length, 1);

    h.reply(socket, socket.sent[0]);
    await first;

    const again = h.api.__test.send(SERVICE, 'Same', 'same-body', { requestClass: 'farm' });
    await waitFor(() => socket.sent.length === 2);
    h.reply(socket, socket.sent[1]);
    await again;
});

test('人为请求替换队列中同 key 自动请求，旧请求收到 superseded 且不发出', async () => {
    await loadProto();
    const h = harness();
    const socket = h.connect();
    const blocker = h.api.__test.send(SERVICE, 'Blocker', 'blocker-body', { requestClass: 'farm' });
    await waitFor(() => socket.sent.length === 1);

    const queued = h.api.__test.send(SERVICE, 'Target', 'target-body', { requestClass: 'farm' });
    const queuedRejected = queued.then(() => null, error => error);
    await wait(10);
    assert.equal(socket.sent.length, 1);

    const manual = h.api.__test.send(SERVICE, 'Target', 'target-body', { requestClass: 'foreground' });
    const oldError = await queuedRejected;
    assert.equal(oldError?.code, 'REQUEST_SUPERSEDED');
    await waitFor(() => socket.sent.length === 2);
    assert.equal(types.GateMessage.decode(socket.sent[1]).meta.method_name, 'Target');

    h.reply(socket, socket.sent[0]);
    h.reply(socket, socket.sent[1]);
    await Promise.all([blocker, manual]);
});

test('严格模式下多个人为请求只保留最后一个，前一个人为请求被取代', async () => {
    await loadProto();
    const h = harness();
    const socket = h.connect();
    const inflight = ['F1', 'F2', 'F3'].map((method) => h.api.__test.send(SERVICE, method, `${method}-body`, { requestClass: 'foreground' }));
    await waitFor(() => socket.sent.length === 3);

    const oldManual = h.api.__test.send(SERVICE, 'ManualA', 'manual-a', { requestClass: 'foreground' });
    const oldRejected = oldManual.then(() => null, error => error);
    await wait(10);
    const latest = h.api.__test.send(SERVICE, 'ManualB', 'manual-b', { requestClass: 'foreground', manualLastWins: true });
    const oldError = await oldRejected;
    assert.equal(oldError?.code, 'REQUEST_SUPERSEDED');
    await wait(10);
    assert.equal(socket.sent.length, 3);

    h.reply(socket, socket.sent[0]);
    await waitFor(() => socket.sent.length === 4);
    assert.equal(types.GateMessage.decode(socket.sent[3]).meta.method_name, 'ManualB');
    h.reply(socket, socket.sent[1]);
    h.reply(socket, socket.sent[2]);
    h.reply(socket, socket.sent[3]);
    await Promise.all([...inflight, latest]);
});

test('scene-barrier 期间普通与人为请求都等待场景切换完成', async () => {
    await loadProto();
    const h = harness();
    const socket = h.connect();
    const scene = h.api.__test.send('gamepb.globalscenepb.GlobalSceneService', 'PlayerSceneLogin', 'scene-body', { requestClass: 'farm' });
    await waitFor(() => socket.sent.length === 1);

    const manual = h.api.__test.send(SERVICE, 'ManualDuringBarrier', 'during-barrier', { requestClass: 'foreground' });
    await wait(20);
    assert.equal(socket.sent.length, 1);

    h.reply(socket, socket.sent[0]);
    await scene;
    await waitFor(() => socket.sent.length === 2);
    assert.equal(types.GateMessage.decode(socket.sent[1]).meta.method_name, 'ManualDuringBarrier');
    h.reply(socket, socket.sent[1]);
    await manual;
});


test('同一 tick 并发相同请求只有一个入队，另一个立即被丢弃', async () => {
    await loadProto();
    const h = harness();
    const socket = h.connect();
    const first = h.api.__test.send(SERVICE, 'SameTick', 'same-tick', { requestClass: 'farm' });
    const second = h.api.__test.send(SERVICE, 'SameTick', 'same-tick', { requestClass: 'farm' });
    await assert.rejects(second, error => error.code === 'REQUEST_DUPLICATE_DROPPED');
    await waitFor(() => socket.sent.length === 1);
    h.reply(socket, socket.sent[0]);
    await first;
});

test('请求内容 key 对相同 body 稳定、不同 body 或不同 intentId 可区分', () => {
    const { requestContentKey, RequestDroppedError, isRequestDropped } = require('../dist/utils/request-drop');
    const a = requestContentKey('scope', 'svc', 'Method', Buffer.from('body'));
    const b = requestContentKey('scope', 'svc', 'Method', Buffer.from('body'));
    const c = requestContentKey('scope', 'svc', 'Method', Buffer.from('other'));
    const d = requestContentKey('scope', 'svc', 'Method', Buffer.from('body'), 'intent-1');
    const e = requestContentKey('scope', 'svc', 'Method', Buffer.from('body'), 'intent-2');
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.notEqual(a, d);
    assert.notEqual(d, e);
    const error = new RequestDroppedError('duplicate', a, 'svc.Method');
    assert.equal(error.code, 'REQUEST_DUPLICATE_DROPPED');
    assert.equal(isRequestDropped(error), true);
});

test('hosted 模式下同内容在途请求同样丢弃后来者，settle 后释放 key', async () => {
    await loadProto();
    const h = harness();
    h.connect();
    const requests = [];
    h.api.__test.setHosted({
        request(service, method, body, options) {
            return new Promise(resolve => requests.push({ service, method, options, resolve }));
        },
    });
    const first = h.api.__test.send(SERVICE, 'HostedSame', 'hosted-body', { requestClass: 'farm' });
    const second = h.api.__test.send(SERVICE, 'HostedSame', 'hosted-body', { requestClass: 'farm' });
    await assert.rejects(second, error => error.code === 'REQUEST_DUPLICATE_DROPPED');
    await waitFor(() => requests.length === 1);
    requests[0].resolve({ body: Buffer.alloc(0), meta: {} });
    await first;

    const third = h.api.__test.send(SERVICE, 'HostedSame', 'hosted-body', { requestClass: 'farm' });
    await waitFor(() => requests.length === 2);
    requests[1].resolve({ body: Buffer.alloc(0), meta: {} });
    await third;
});
