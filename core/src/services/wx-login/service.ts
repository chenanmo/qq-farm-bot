import { CookieJar, httpRequest } from './channels/http';
import { getChannel, isChannelAvailable } from './channels/registry';
import type { ChannelCredential, ChannelId, ScanChannel } from './channels/types';
import { ChannelExchangeError } from './channels/types';
import { getNativeWxLoginCode } from './native-protocol';
import { getDeviceIdentity } from './device-identity';
import { getEnhancedCode } from './enhanced-provider';
import { seedDeviceCookies } from './channels/device-identity';
const { createModuleLogger } = require('../logger');

const wxLoginLogger = createModuleLogger('wx-login');

const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
/** 官方扫码 HAR 使用 lp.open.weixin.qq.com；long.* 的旧轮询域名在部分网络下不可达。 */
const QR_POLL_URL = 'https://lp.open.weixin.qq.com/connect/l/qrconnect';

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

/** 一次扫码会话：渠道、OAuth state 与按域隔离的 cookie 罐。 */
export interface WxLoginSession {
    channel: ChannelId;
    /** OAuth state，各渠道要求不同（手游助手必须是数字）。 */
    state: string;
    jar: CookieJar;
    uuid: string;
    /** 渠道专属二维码页 / 轮询请求头（UA、Referer）。 */
    requestHeaders?: Record<string, string>;
    /** 上次轮询的 errcode，用于官方的 last= 参数。 */
    lastPollCode?: string;
    oauthCode?: string;
    openid?: string;
    nickname?: string;
    loginBuffer?: string;
}

const STAGE_LABELS: Record<string, string> = {
    guid_register: 'guid 激活',
    oauth_callback: '微信授权回调',
    login_buffer: '换取登录票据',
    refresh_token: '刷新登录凭据',
    transport: '渠道通信',
    rpc: '渠道指令',
};

/** 已知的渠道失败形态，转成面板可直接操作的中文提示（不回显服务端原文与凭据）。 */
const KNOWN_ERRORS: Array<[RegExp, string]> = [
    [/receive pong/i, 'guid 激活未收到网关应答，请检查网络后重试'],
    [/state is invalid/i, '扫码会话状态校验失败，请重新打开二维码再扫'],
];

/** 渠道错误转成面板可读文案；保留阶段但不回显服务端原文与凭据。 */
function describeChannelError(channel: ScanChannel, error: unknown): string {
    if (error instanceof ChannelExchangeError) {
        const stage = STAGE_LABELS[error.stage] || error.stage;
        // 把可操作细节带出来：回调 HTTP 状态、缺失字段，避免只看到笼统的「回调失败」。
        const httpStatus = /\bHTTP (\d{3})\b/.exec(error.message)?.[1];
        const missingField = /did not provide (openid|access token)/i.exec(error.message)?.[1];
        const detail = httpStatus ? `HTTP ${httpStatus}` : missingField ? `缺少 ${missingField}` : '';
        const suffix = error.code !== null
            ? `（代码 ${error.code}${detail ? `，${detail}` : ''}）`
            : detail ? `（${detail}）` : '';
        for (const [pattern, text] of KNOWN_ERRORS) {
            if (pattern.test(error.message)) return `${channel.label}${text}`;
        }
        if (error.stage === 'oauth_callback' && error.code === -107) {
            return `${channel.label}微信授权被拒绝（-107）：设备身份未通过校验，请先运行 tools/wx-import-identity.cjs 导入本机抓包设备身份`;
        }
        return `${channel.label}${stage}失败${suffix}`;
    }
    const message = String((error as any)?.message || error || '').trim();
    for (const [pattern, text] of KNOWN_ERRORS) {
        if (pattern.test(message)) return text;
    }
    return message.slice(0, 200) || '微信扫码登录失败';
}

export class WxLoginService {
    /** 按渠道创建二维码会话；不传渠道时用注册表默认项（腾讯手游助手）。 */
    async createQrSession(channelId?: ChannelId | string): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const channel = getChannel(channelId);
        if (!isChannelAvailable(channel.id)) {
            throw new Error(`${channel.label}扫码渠道已停用，请改用腾讯手游助手或雷电模拟器`);
        }
        const jar = new CookieJar();
        // 渠道可能需要先做异步激活（应用宝 guid 注册），再生成 OAuth 地址。
        const spec = await channel.buildOAuth();
        // 官方客户端的 qq.com 设备身份 Cookie：二维码页、轮询与 OAuth 回调全程携带，
        // 缺这套 Cookie 时 pcyyb_oauth / syzs_oauth 会判 -107 RC_NO_AUTH_ERR。
        if (spec.cookies) seedDeviceCookies(jar, spec.cookies);
        const page = await httpRequest(spec.url, jar, { headers: spec.headers });
        if (page.status < 200 || page.status >= 300) {
            throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        }
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await httpRequest(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, jar, { headers: spec.headers });
        if (qr.status < 200 || qr.status >= 300) {
            throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        }
        return {
            session: { channel: channel.id, state: spec.state, jar, uuid, requestHeaders: spec.headers },
            qr: qr.body,
        };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid });
        // 官方在「已扫未确认」(404) 之后才带 last=404 等待授权；408 等待态不能带 last。
        if (session.lastPollCode === '404') params.set('last', '404');
        // 二维码页的 Referer 是宿主首页，轮询脚本的 Referer 固定为微信授权页、Accept 为 */*。
        const pollHeaders = session.requestHeaders
            ? { ...session.requestHeaders, Referer: 'https://open.weixin.qq.com/', Accept: '*/*' }
            : undefined;
        const response = await httpRequest(`${QR_POLL_URL}?${params}`, session.jar, {
            timeout: 35_000,
            headers: pollHeaders,
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode) session.lastPollCode = errcode;
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1]?.trim();
            if (!code) throw new Error('WeChat authorization response did not include a code');
            session.oauthCode = code;
            wxLoginLogger.info('微信扫码授权成功', { channel: session.channel, uuid: session.uuid, codeLength: code.length });
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    /** 用渠道把扫码 Code 换成 loginBuffer；成功后才把字段写回 session。 */
    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
        const channel = getChannel(session.channel);
        let credential: ChannelCredential;
        try {
            credential = await channel.exchange(session.oauthCode, { jar: session.jar, state: session.state });
        } catch (error: any) {
            const message = describeChannelError(channel, error);
            wxLoginLogger.error('微信扫码登录失败', {
                channel: channel.id,
                uuid: session.uuid,
                stage: error instanceof ChannelExchangeError ? error.stage : '',
                statusCode: error instanceof ChannelExchangeError ? (error.code ?? 0) : 0,
                message,
            });
            throw new Error(message);
        }
        // 授权完成后 cookie 不再需要，避免长期持有。
        session.jar.clear();
        session.openid = credential.openid;
        session.nickname = credential.nickname || '';
        session.loginBuffer = credential.loginBuffer;
        return { openid: session.openid, loginBuffer: session.loginBuffer };
    }

    async issueCode(session: WxLoginSession | Pick<WxLoginSession, 'loginBuffer'>, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        // 同一账号始终呈现同一台设备：种子持久化在数据目录，按 openid 派生。
        return getNativeWxLoginCode(session.loginBuffer, appId, getDeviceIdentity((session as WxLoginSession).openid));
    }

    /**
     * 按来源取码：默认仍走本地 loginBuffer + native 取码；
     * enhanced 走用户自建 Enhanced，不依赖 loginBuffer。
     */
    async issueCodeFromSource(
        source: 'native' | 'enhanced' | string,
        session: WxLoginSession | Pick<WxLoginSession, 'loginBuffer'> | null,
        appId: string,
        options: { ref?: string } = {},
    ): Promise<string> {
        if (source !== 'enhanced') {
            if (!session) throw new Error('WeChat login session has not been confirmed');
            return this.issueCode(session, appId);
        }
        const settings = require('../../models/store').getLoginSettings();
        if (!settings?.enhancedEnabled) throw new Error('外部 Enhanced 取码未启用，请先在登录设置中开启');
        const ref = String(options.ref || settings.enhancedRef || '').trim();
        if (!ref) throw new Error('未指定 Enhanced 账号 ref');
        const result = await getEnhancedCode({
            baseUrl: settings.enhancedBaseUrl,
            protocolToken: settings.enhancedProtocolToken,
            integrationToken: settings.enhancedIntegrationToken,
            ref,
            appId,
            timeoutMs: settings.enhancedTimeoutMs,
            minIntervalMs: settings.enhancedMinIntervalMs,
        });
        return result.code;
    }

    destroy(session: WxLoginSession): void {
        session.jar?.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
    }
}

export { describeChannelError };
