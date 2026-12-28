import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { getDataDir } = require('../../config/runtime-paths');

export interface DeviceIdentity {
    /** ManualAuth 的设备块（32 字节）。 */
    appDeviceId: Buffer;
    /** JSAPI 会话设备：本地管理单播 MAC 字符串。 */
    sessDevice: Buffer;
}

const SEED_FILE = 'wx-login-device-seed.json';

let cachedSeed: Buffer | undefined;

/**
 * 实例种子持久化在数据目录：同一台机器重启、重扫、缓存重建都派生出同一台设备，
 * 不同账号派生出不同设备（对标 YYB-Go-Enhanced 的 protocol_device_seed）。
 */
function getSeed(): Buffer | undefined {
    if (cachedSeed) return cachedSeed;
    const file = path.join(getDataDir(), SEED_FILE);
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const seed = Buffer.from(String(raw?.seed || ''), 'hex');
        if (seed.length >= 16) {
            cachedSeed = seed;
            return cachedSeed;
        }
    } catch { /* 没有种子文件时走下面新建 */ }
    const fresh = crypto.randomBytes(32);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ seed: fresh.toString('hex') }));
    } catch { /* 写盘失败就只用内存种子，本次进程内仍稳定 */ }
    cachedSeed = fresh;
    return cachedSeed;
}

function deviceHmac(seed: Buffer, label: string, account: string): Buffer {
    const h = crypto.createHmac('sha256', seed);
    h.update(label);
    h.update(Buffer.from([0]));
    h.update(account);
    return h.digest();
}

/** 本地管理单播 MAC：首字节置本地位、清组播位，与官方客户端形状一致。 */
function formatSessDevice(mac: Buffer): Buffer {
    const b = Buffer.from(mac.subarray(0, 6));
    b[0] = (b[0] | 0x02) & 0xfe;
    return Buffer.from(b.toString('hex').toUpperCase().match(/../g)!.join('-'));
}

/**
 * 按账号派生稳定设备身份。没有账号键（例如还没拿到 openid）时退回随机设备，
 * 保持旧行为，不让取码因为缺账号键而失败。
 */
export function getDeviceIdentity(accountKey?: string): DeviceIdentity | undefined {
    const account = String(accountKey || '').trim();
    if (!account) return undefined;
    const seed = getSeed();
    if (!seed) return undefined;
    return {
        appDeviceId: deviceHmac(seed, 'qq-farm-bot/app-device/v1', account),
        sessDevice: formatSessDevice(deviceHmac(seed, 'qq-farm-bot/sess-device/v1', account)),
    };
}