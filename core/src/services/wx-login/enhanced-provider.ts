export {};

/**
 * 外部 Enhanced 取码。
 *
 * 只负责向用户自建的 YYB-Go-Enhanced 请求微信小程序 Code，不依赖本地 loginBuffer，
 * 也不改动 Enhanced 的协议。Code 一次性且短时效：这里不缓存 Code，只记录最近一次
 * 取码时间用于限速，并对同一 ref 的并发请求做单飞。
 */
const axios = require('axios').default;

export const ENHANCED_TARGET_APP_ID = 'wx5306c5978fdb76e4';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MIN_INTERVAL_MS = 3_000;
const PROTOCOL_CODE_PATH = '/wxapp/getCode';
const INTEGRATION_CODE_PATH = '/integration/actions/get-code';
const INTEGRATION_ACCOUNTS_PATH = '/integration/accounts';

export class EnhancedError extends Error {
    readonly status: number;
    readonly retryAfterSec: number;

    constructor(message: string, status = 0, retryAfterSec = 0) {
        super(message);
        this.name = 'EnhancedError';
        this.status = status;
        this.retryAfterSec = retryAfterSec;
    }
}

export interface EnhancedCodeResult {
    code: string;
    openid: string;
}

export interface EnhancedAccount {
    id: number | string;
    display_name: string;
    status: string;
    remark: string;
    openid_masked: string;
}

/** 去尾部斜杠并只允许 http/https；地址非法时给出可读错误。 */
export function normalizeEnhancedBaseUrl(input: unknown): string {
    const raw = String(input || '').trim();
    if (!raw) throw new EnhancedError('未配置 Enhanced 地址，请先在登录设置中填写');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        throw new EnhancedError('Enhanced 地址格式无效，请填写完整的 http(s) 地址');
    }
    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        throw new EnhancedError('Enhanced 地址格式无效，请填写完整的 http(s) 地址');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new EnhancedError('Enhanced 地址只支持 http 或 https');
    }
    return raw.replace(/\/+$/, '');
}

function positiveTimeout(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : DEFAULT_TIMEOUT_MS;
}

function minInterval(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_MIN_INTERVAL_MS;
}

function retryAfterFrom(headers: any, data: any): number {
    const header = Number(headers?.['retry-after']);
    if (Number.isFinite(header) && header > 0) return Math.ceil(header);
    const body = Number(data?.retry_after ?? data?.retryAfter);
    return Number.isFinite(body) && body > 0 ? Math.ceil(body) : 0;
}

/** 非 2xx 状态映射为面板可读中文；不拼接令牌与响应原文。 */
function throwForStatus(status: number, data: any, headers: any, scope: 'account' | 'qr' = 'account'): never {
    const retryAfter = retryAfterFrom(headers, data);
    switch (status) {
        case 401:
            throw new EnhancedError('Enhanced 令牌无效，请检查 protocol token / integration token', status);
        case 403:
            throw new EnhancedError('Enhanced 拒绝了该请求，请检查 AppID 白名单或风控状态', status);
        case 404:
            throw new EnhancedError(scope === 'qr'
                ? 'Enhanced 扫码会话已失效，请重新获取二维码'
                : 'Enhanced 中找不到该账号 ref，请检查账号 ID/OpenID', status);
        case 409:
            if (scope === 'qr') {
                const msg = envelopeMessage(data);
                if (/buffer not ready/i.test(msg))
                    throw new EnhancedError('Enhanced 授权确认未完成（buffer not ready），请稍后重试或重新获取二维码', status);
                if (/cancelled/i.test(msg))
                    throw new EnhancedError('Enhanced 扫码会话已取消，请重新获取二维码', status);
                throw new EnhancedError('Enhanced 扫码会话状态异常，请重新获取二维码', status);
            }
            throw new EnhancedError('该账号需要重新扫码，请先在 Enhanced 控制台处理', status);
        case 422: {
            // Enhanced v0.3.21+：应用宝/手游助手回调失败返回 422，且 data.retryable=false。
            const msg = envelopeMessage(data);
            if (scope === 'qr') {
                throw new EnhancedError(msg ? `${msg}，请重新获取二维码` : 'Enhanced 微信授权回调失败，请重新获取二维码', status);
            }
            throw new EnhancedError(msg || 'Enhanced 请求参数被拒绝，请检查 AppID 和账号配置', status);
        }
        case 429:
            throw new EnhancedError(
                retryAfter > 0 ? `Enhanced 本地限流，请 ${retryAfter} 秒后重试` : 'Enhanced 本地限流，请稍后重试',
                status,
                retryAfter,
            );
        case 502:
            if (scope === 'qr') {
                const msg = envelopeMessage(data);
                throw new EnhancedError(msg ? `Enhanced 扫码失败：${msg}` : 'Enhanced 扫码服务请求失败，请稍后重试', status);
            }
            throw new EnhancedError('Enhanced 上游未返回 code，请检查目标 AppID 和账号授权状态', status);
        case 503:
            throw new EnhancedError('Enhanced 集成接口未启用，请配置 YYB_INTEGRATION_TOKEN', status);
        default: {
            const msg = envelopeMessage(data);
            throw new EnhancedError(msg || `Enhanced 请求失败（HTTP ${status}）`, status);
        }
    }
}

async function requestJson(url: string, options: {
    method?: string;
    token?: string;
    body?: any;
    timeoutMs?: number;
}): Promise<{ status: number; data: any; headers: any }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let response: any;
    try {
        response = await axios.request({
            url,
            method: options.method || 'GET',
            headers,
            data: options.body,
            timeout: positiveTimeout(options.timeoutMs),
            validateStatus: () => true,
            responseType: 'json',
        });
    } catch {
        throw new EnhancedError('无法连接 Enhanced，请检查地址、端口和网络');
    }
    return { status: Number(response.status) || 0, data: response.data, headers: response.headers || {} };
}

function isEnvelope(data: any): data is { code?: number; msg?: string; message?: string; data?: any } {
    return !!data && typeof data === 'object' && !Array.isArray(data);
}

/** 下载图片字节（二维码兜底用）；令牌只发给 Enhanced。 */
async function requestBinary(url: string, token: string | undefined, timeoutMs?: number): Promise<{ status: number; data: Buffer; contentType: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
        const response: any = await axios.request({
            url,
            method: 'GET',
            headers,
            timeout: positiveTimeout(timeoutMs),
            validateStatus: () => true,
            responseType: 'arraybuffer',
        });
        const body = response.data ? Buffer.from(response.data) : Buffer.alloc(0);
        return {
            status: Number(response.status) || 0,
            data: body,
            contentType: String(response.headers?.['content-type'] || ''),
        };
    } catch {
        throw new EnhancedError('无法连接 Enhanced，请检查地址、端口和网络');
    }
}

function imageDataUri(base64: string, contentType = ''): string {
    const value = String(base64 || '').trim();
    if (!value) return '';
    if (/^data:image\//i.test(value)) return value;
    const mime = contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/jpeg';
    return `data:${mime};base64,${value}`;
}

function pickInlineImage(data: any): string {
    for (const key of ['image_base64', 'imageBase64', 'qr_base64', 'qrBase64', 'image']) {
        const value = data?.[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
}

function envelopeMessage(data: any): string {
    return String(data?.msg || data?.message || '').trim();
}

/** 解析成功信封：code 必须为 0，返回 data。 */
function unwrapEnvelope(data: any): any {
    if (!isEnvelope(data)) {
        throw new EnhancedError('Enhanced 返回了非 JSON，请检查地址、反向代理和 HTTPS 配置');
    }
    const code = Number(data.code);
    if (data.code !== undefined && Number.isFinite(code) && code !== 0) {
        const msg = envelopeMessage(data);
        throw new EnhancedError(msg || `Enhanced 返回失败（code=${code}）`);
    }
    return data.data;
}

function extractCode(data: any): string {
    const code = data?.result?.code;
    return typeof code === 'string' ? code.trim() : '';
}

// 只记录最近一次取码时间与在途请求，不缓存 code。
const lastCodeAt = new Map<string, number>();
const inflight = new Map<string, Promise<EnhancedCodeResult>>();

/** 测试辅助：清空限速与单飞状态。 */
export function resetEnhancedState(): void {
    lastCodeAt.clear();
    inflight.clear();
}

export interface EnhancedCodeOptions {
    baseUrl: string;
    protocolToken?: string;
    integrationToken?: string;
    ref: string;
    appId?: string;
    timeoutMs?: number;
    minIntervalMs?: number;
}

/**
 * 获取微信小程序 Code。优先使用协议令牌的 /wxapp/getCode；
 * 未配置协议令牌时退回集成令牌的 /integration/actions/get-code。
 */
export async function getEnhancedCode(options: EnhancedCodeOptions): Promise<EnhancedCodeResult> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const ref = String(options.ref || '').trim();
    if (!ref) throw new EnhancedError('未指定 Enhanced 账号 ref，请选择账号或填写 ref');
    const appId = String(options.appId || ENHANCED_TARGET_APP_ID).trim();
    const useProtocol = !!String(options.protocolToken || '').trim();
    const useIntegration = !!String(options.integrationToken || '').trim();
    if (!useProtocol && !useIntegration) {
        throw new EnhancedError('未配置 Enhanced 令牌，请填写 protocol token 或 integration token');
    }
    const key = `${baseUrl}|${ref}|${appId}|${useProtocol ? 'protocol' : 'integration'}`;
    const existing = inflight.get(key);
    if (existing) return existing;

    const interval = minInterval(options.minIntervalMs);
    const rateKey = `${baseUrl}|${ref}`;
    const last = lastCodeAt.get(rateKey) || 0;
    const waitMs = last + interval - Date.now();
    if (waitMs > 0) {
        throw new EnhancedError(`取码过于频繁，请 ${Math.ceil(waitMs / 1000)} 秒后重试`, 429, Math.ceil(waitMs / 1000));
    }

    const task = (async (): Promise<EnhancedCodeResult> => {
        const token = useProtocol ? String(options.protocolToken) : String(options.integrationToken);
        const path = useProtocol ? PROTOCOL_CODE_PATH : INTEGRATION_CODE_PATH;
        const response = await requestJson(`${baseUrl}${path}`, {
            method: 'POST',
            token,
            body: { ref, app_id: appId },
            timeoutMs: options.timeoutMs,
        });
        if (response.status < 200 || response.status >= 300) {
            try {
                throwForStatus(response.status, response.data, response.headers);
            } catch (error) {
                // 429 按 Retry-After 退避：记录到下次允许取码的时刻。
                if (error instanceof EnhancedError && error.status === 429 && error.retryAfterSec > 0) {
                    lastCodeAt.set(rateKey, Date.now() + error.retryAfterSec * 1000);
                }
                throw error;
            }
        }
        const data = unwrapEnvelope(response.data);
        const code = extractCode(data);
        if (!code) throw new EnhancedError('Enhanced 未返回 code，请检查目标 AppID 和账号授权状态', 502);
        lastCodeAt.set(rateKey, Date.now());
        const openid = String(data?.openid || '');
        return { code, openid };
    })().finally(() => {
        inflight.delete(key);
    });
    inflight.set(key, task);
    return task;
}

/** 拉取 Enhanced 账号列表，供前端下拉选择。 */
export async function listEnhancedAccounts(options: {
    baseUrl: string;
    integrationToken: string;
    timeoutMs?: number;
}): Promise<{ items: EnhancedAccount[]; count: number }> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const token = String(options.integrationToken || '').trim();
    if (!token) throw new EnhancedError('未配置 integration token，无法读取 Enhanced 账号列表，请先在登录设置中填写');
    const response = await requestJson(`${baseUrl}${INTEGRATION_ACCOUNTS_PATH}`, {
        token,
        timeoutMs: options.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
        throwForStatus(response.status, response.data, response.headers);
    }
    const data = unwrapEnvelope(response.data);
    const rows = Array.isArray(data?.items) ? data.items : [];
    const items: EnhancedAccount[] = rows.map((row: any) => ({
        id: row?.id ?? '',
        display_name: String(row?.display_name || row?.displayName || ''),
        status: String(row?.status || ''),
        remark: String(row?.remark || ''),
        openid_masked: String(row?.openid_masked || row?.openidMasked || ''),
    }));
    return { items, count: Number(data?.count) || items.length };
}

/** 测试连接：优先用 integration token 调账号列表，失败或无令牌时探测 /health。 */
export async function testEnhancedConnection(options: {
    baseUrl: string;
    token?: string;
    timeoutMs?: number;
}): Promise<{ ok: true; message: string }> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const token = String(options.token || '').trim();
    if (token) {
        const response = await requestJson(`${baseUrl}${INTEGRATION_ACCOUNTS_PATH}`, {
            token,
            timeoutMs: options.timeoutMs,
        });
        if (response.status < 200 || response.status >= 300) {
            throwForStatus(response.status, response.data, response.headers);
        }
        const data = unwrapEnvelope(response.data);
        const count = Number(data?.count) || (Array.isArray(data?.items) ? data.items.length : 0);
        return { ok: true, message: `连接成功，读取到 ${count} 个 Enhanced 账号` };
    }
    const response = await requestJson(`${baseUrl}/health`, { timeoutMs: options.timeoutMs });
    if (response.status >= 200 && response.status < 300) {
        return { ok: true, message: '连接成功（未提供令牌，仅探测到 Enhanced 服务）' };
    }
    throwForStatus(response.status, response.data, response.headers);
}

// ===== Enhanced 扫码登录（yyb 登录） =====

const QR_LOGIN_PATH = '/wx/qrcodeauth';
/**
 * yyb 登录默认用腾讯电脑管家渠道建码。
 * Enhanced v0.3.22 的 appstore 渠道在 pcyyb_oauth 回调仍可能被网关判 403 -107
 * （设备标识无效或未登记）；pcmgr 走独立换票接口，不经过 pcyyb_oauth。
 */
export const ENHANCED_QR_PRODUCT = 'pcmgr';
export const ENHANCED_QR_PRODUCTS = Object.freeze([
    { id: 'pcmgr', label: '腾讯电脑管家', description: '默认渠道，独立换票，不经过应用宝回调' },
    { id: 'appstore', label: '应用宝', description: '官方应用宝客户端渠道' },
    { id: 'gameassist', label: '腾讯手游助手', description: '腾讯手游助手渠道' },
    { id: 'ldplayer', label: '雷电模拟器', description: '雷电渠道，一次性票据，掉线需重扫' },
    { id: 'qbbrowser', label: 'QQ 浏览器', description: 'QQ 浏览器独立扫码渠道' },
]);
export function isEnhancedQrProduct(value: unknown): boolean {
    const id = String(value || '').trim().toLowerCase();
    return ENHANCED_QR_PRODUCTS.some(item => item.id === id);
}

export interface EnhancedQrSession {
    sessionId: string;
    imageBase64: string;
    status: string;
    product: string;
}

export interface EnhancedQrAccount {
    id: string;
    openid: string;
    nickname: string;
    status: string;
}

function qrUrl(baseUrl: string, sessionId: string, action: string): string {
    return `${baseUrl}${QR_LOGIN_PATH}/${encodeURIComponent(sessionId)}/${action}`;
}

/** 创建 Enhanced 扫码会话，返回可直接展示的二维码 data URI。 */
export async function createEnhancedQr(options: {
    baseUrl: string;
    protocolToken?: string;
    timeoutMs?: number;
    /** 扫码渠道；不传时用 pcmgr，传空串则交给 Enhanced 的默认渠道设置。 */
    product?: string;
}): Promise<EnhancedQrSession> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const token = String(options.protocolToken || '').trim() || undefined;
    const product = options.product === undefined ? ENHANCED_QR_PRODUCT : String(options.product).trim();
    const response = await requestJson(`${baseUrl}${QR_LOGIN_PATH}?as_base64=true`, {
        method: 'POST',
        token,
        body: product ? { product } : {},
        timeoutMs: options.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
        throwForStatus(response.status, response.data, response.headers, 'qr');
    }
    const data = unwrapEnvelope(response.data);
    const sessionId = String(data?.session_id || '').trim();
    if (!sessionId) throw new EnhancedError('Enhanced 未返回扫码会话，请检查 Enhanced 版本');
    // 不同 Enhanced 版本/部署返回的图片字段不一致：优先内联 base64，
    // 没有时由后端带令牌拉 image_url 再转 base64（浏览器仍然不直连 Enhanced）。
    let image = imageDataUri(pickInlineImage(data));
    const imageUrl = String(data?.image_url || data?.qr_url || '').trim();
    if (!image && imageUrl) {
        let absolute = imageUrl;
        try {
            absolute = new URL(imageUrl, `${baseUrl}/`).toString();
        } catch {
            absolute = '';
        }
        if (absolute) {
            const binary = await requestBinary(absolute, token, options.timeoutMs);
            if (binary.status >= 200 && binary.status < 300 && binary.data.length) {
                image = imageDataUri(binary.data.toString('base64'), binary.contentType);
            }
        }
    }
    if (!image) {
        const fields = data && typeof data === 'object' ? Object.keys(data).join(',') : '';
        throw new EnhancedError(`Enhanced 未返回二维码图片${fields ? `（返回字段：${fields}）` : ''}`);
    }
    return {
        sessionId,
        imageBase64: image,
        status: String(data?.status || 'pending'),
        product: String(data?.product || product),
    };
}

/** 轮询扫码状态：pending / scanned / authorized / cancelled / expired。 */
export async function pollEnhancedQr(options: {
    baseUrl: string;
    protocolToken?: string;
    sessionId: string;
    timeoutMs?: number;
}): Promise<{ status: string }> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const response = await requestJson(qrUrl(baseUrl, options.sessionId, 'poll'), {
        token: String(options.protocolToken || '').trim() || undefined,
        timeoutMs: options.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
        throwForStatus(response.status, response.data, response.headers, 'qr');
    }
    const data = unwrapEnvelope(response.data);
    const rawStatus = String(data?.status || 'pending');
    // Enhanced 确认完成后再次轮询会返回 confirmed，对前端等同 authorized。
    return { status: rawStatus === 'confirmed' ? 'authorized' : rawStatus };
}

/** 确认扫码：Enhanced 保存并激活账号，返回该账号的身份信息。 */
export async function confirmEnhancedQr(options: {
    baseUrl: string;
    protocolToken?: string;
    sessionId: string;
    timeoutMs?: number;
}): Promise<EnhancedQrAccount> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    const response = await requestJson(qrUrl(baseUrl, options.sessionId, 'confirm'), {
        method: 'POST',
        token: String(options.protocolToken || '').trim() || undefined,
        body: {},
        timeoutMs: options.timeoutMs,
    });
    if (response.status < 200 || response.status >= 300) {
        throwForStatus(response.status, response.data, response.headers, 'qr');
    }
    const data = unwrapEnvelope(response.data);
    const id = String(data?.id ?? '').trim();
    if (!id) throw new EnhancedError('Enhanced 未返回账号信息，请刷新后重试');
    return {
        id,
        openid: String(data?.openid || ''),
        nickname: String(data?.nickname || data?.remark || ''),
        status: String(data?.status || ''),
    };
}

/** 取消扫码会话；失败不抛错，前端只做清理。 */
export async function cancelEnhancedQr(options: {
    baseUrl: string;
    protocolToken?: string;
    sessionId: string;
    timeoutMs?: number;
}): Promise<void> {
    const baseUrl = normalizeEnhancedBaseUrl(options.baseUrl);
    try {
        await requestJson(qrUrl(baseUrl, options.sessionId, 'cancel'), {
            method: 'POST',
            token: String(options.protocolToken || '').trim() || undefined,
            body: {},
            timeoutMs: options.timeoutMs,
        });
    } catch {
        // 会话可能已经过期或被消费，取消失败不影响后续流程。
    }
}
