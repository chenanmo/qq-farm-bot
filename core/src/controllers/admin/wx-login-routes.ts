import crypto from 'node:crypto';
import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
import { WxLoginService } from '../../services/wx-login/service';
import type { ScanStatus, WxLoginSession } from '../../services/wx-login/service';
import { scheduleUnrefTimer } from '../../services/wx-login/appstore2/task-expiry';

export { };

const { createAuthRequired } = require('./middleware');
const store = require('../../models/store');
const { listChannels, getChannel, isChannelAvailable } = require('../../services/wx-login/channels/registry');
const { createModuleLogger } = require('../../services/logger');
const wxLoginRouteLogger = createModuleLogger('wx-login');
const { getEnhancedCode, listEnhancedAccounts, testEnhancedConnection, createEnhancedQr, pollEnhancedQr, confirmEnhancedQr, cancelEnhancedQr, EnhancedError, ENHANCED_QR_PRODUCT, ENHANCED_QR_PRODUCTS, isEnhancedQrProduct } = require('../../services/wx-login/enhanced-provider');

const TARGET_APP_ID = 'wx5306c5978fdb76e4';
const TASK_TTL_MS = 110_000;
type Status = ScanStatus | 'ready_for_code' | 'failed';
interface Task { id: string; createdAt: number; status: Status; session: WxLoginSession; qr: Buffer; code?: string; pending?: Promise<void>; cleanupTimer?: ReturnType<typeof setTimeout>; }
const tasks = new Map<string, Task>();
const wxLogin = new WxLoginService();

function destroy(task: Task): void {
    if (task.cleanupTimer) { clearTimeout(task.cleanupTimer); task.cleanupTimer = undefined; }
    wxLogin.destroy(task.session);
    task.code = undefined;
    tasks.delete(task.id);
}
function publicTask(task: Task) {
    const channel = getChannel(task.session.channel);
    return {
        task_id: task.id,
        app_id: TARGET_APP_ID,
        status: task.status,
        channel: channel.id,
        channel_label: channel.label,
        can_refresh: channel.canRefresh,
        expires_at: Math.floor((task.createdAt + TASK_TTL_MS) / 1000),
    };
}
function findTask(req: Request, res: Response): Task | null {
    const task = tasks.get(String(req.params.taskId || ''));
    if (!task || Date.now() - task.createdAt > TASK_TTL_MS) { if (task) destroy(task); res.status(404).json({ ok: false, error: 'Login task not found or expired' }); return null; }
    return task;
}
async function createTask(channelId?: string): Promise<Task> {
    const { session, qr } = await wxLogin.createQrSession(channelId);
    const task: Task = { id: crypto.randomBytes(32).toString('hex'), createdAt: Date.now(), status: 'waiting', session, qr };
    tasks.set(task.id, task);
    if (session.channel === 'appstore2') {
        task.cleanupTimer = scheduleUnrefTimer(TASK_TTL_MS + 1_000, () => {
            if (tasks.get(task.id) === task) destroy(task);
        });
    }
    return task;
}
async function poll(task: Task): Promise<void> { if (task.status === 'authorized' || task.status === 'ready_for_code') return; task.status = await wxLogin.poll(task.session); }
async function confirm(task: Task): Promise<void> {
    if (task.status !== 'authorized') throw new Error('Waiting for scan authorization');
    await wxLogin.confirm(task.session);
    task.status = 'ready_for_code';
}
async function consumeCode(task: Task, accountId?: string): Promise<void> { if (task.status !== 'ready_for_code') throw new Error('Login code is not ready'); task.code = await wxLogin.issueCode(task.session, TARGET_APP_ID, accountId); }

function mountWxLoginRoutes(app: Application, ctx: AdminContext): void {
    app.use('/api/wx-login', createAuthRequired(ctx));

    // 渠道列表由注册表下发：顺序、展示名、失效标记都在后端一处维护。
    app.get('/api/wx-login/channels', (_req, res) => {
        res.json({ ok: true, data: { channels: listChannels(), default_channel: getChannel().id } });
    });

    /** Enhanced 上游失败统一转成可读错误；不返回令牌与上游原文。 */
    function enhancedErrorResponse(res: Response, error: any) {
        const message = String(error?.message || error || '外部取码失败');
        const status = (error instanceof EnhancedError && error.status > 0) ? 502 : 400;
        res.status(status).json({ ok: false, error: message });
    }

    // 外部 Enhanced 取码：不依赖 loginBuffer，直接用配置的 ref 换微信小程序 Code。
    app.post('/api/wx-login/enhanced/code', async (req, res) => {
        try {
            const settings = store.getLoginSettings();
            if (!settings?.enhancedEnabled) {
                return res.status(400).json({ ok: false, error: '外部 Enhanced 取码未启用，请先在登录设置中开启' });
            }
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const ref = String(body.ref || settings.enhancedRef || '').trim();
            if (!ref) return res.status(400).json({ ok: false, error: '未指定 Enhanced 账号 ref' });
            const appId = String(body.app_id || TARGET_APP_ID);
            const result = await getEnhancedCode({
                baseUrl: settings.enhancedBaseUrl,
                protocolToken: settings.enhancedProtocolToken,
                integrationToken: settings.enhancedIntegrationToken,
                ref,
                appId,
                timeoutMs: settings.enhancedTimeoutMs,
                minIntervalMs: settings.enhancedMinIntervalMs,
            });
            res.json({ ok: true, data: { code: result.code, openid: result.openid, app_id: appId, source: 'enhanced' } });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    // 测试地址/令牌；token 留空时用已保存的 integration token。
    app.post('/api/wx-login/enhanced/test', async (req, res) => {
        try {
            const settings = store.getLoginSettings();
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const baseUrl = String(body.baseUrl || settings.enhancedBaseUrl || '').trim();
            const token = String(body.token || '').trim() || settings.enhancedIntegrationToken;
            const result = await testEnhancedConnection({
                baseUrl,
                token,
                timeoutMs: body.timeoutMs || settings.enhancedTimeoutMs,
            });
            res.json({ ok: true, data: result });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    // 代理 Enhanced 账号列表，供前端下拉选择；只接受 integration token。
    app.get('/api/wx-login/enhanced/accounts', async (_req, res) => {
        try {
            const settings = store.getLoginSettings();
            const result = await listEnhancedAccounts({
                baseUrl: settings.enhancedBaseUrl,
                integrationToken: settings.enhancedIntegrationToken,
                timeoutMs: settings.enhancedTimeoutMs,
            });
            res.json({ ok: true, data: result });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    /** yyb 登录前置检查：必须已启用并配置 Enhanced 地址。 */
    function enhancedQrSettings(res: Response) {
        const settings = store.getLoginSettings();
        if (!settings?.enhancedEnabled || !String(settings.enhancedBaseUrl || '').trim()) {
            res.status(400).json({ ok: false, error: 'yyb 登录未配置，请先在登录设置中启用并填写 Enhanced 地址' });
            return null;
        }
        return settings;
    }

    /** Enhanced 的 poll 会挂起最多 35s，confirm 还可能重试换票，超时要留足。 */
    function qrTimeout(settings: any, floorMs: number): number {
        return Math.max(Number(settings.enhancedTimeoutMs) || 0, floorMs);
    }

    // yyb 登录可选的 Enhanced 扫码渠道；default_product 返回登录设置里保存的渠道（无效回落 pcmgr）。
    app.get('/api/wx-login/enhanced/products', (_req, res) => {
        const settings = store.getLoginSettings();
        const saved = String(settings?.enhancedProduct || '').trim().toLowerCase();
        const defaultProduct = isEnhancedQrProduct(saved) ? saved : ENHANCED_QR_PRODUCT;
        res.json({ ok: true, data: { products: ENHANCED_QR_PRODUCTS, default_product: defaultProduct } });
    });

    // 登录弹窗切换 yyb 扫码渠道后持久化：只更新 enhancedProduct，不触碰其它登录设置。
    app.post('/api/wx-login/enhanced/product', (req, res) => {
        try {
            const product = typeof req.body?.product === 'string' ? req.body.product.trim().toLowerCase() : '';
            if (!isEnhancedQrProduct(product)) {
                return res.status(400).json({ ok: false, error: '不支持的 yyb 扫码渠道，请重新选择' });
            }
            const settings = store.setLoginSettings({ enhancedProduct: product });
            res.json({ ok: true, data: { product: settings.enhancedProduct } });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    // yyb 登录：由 Enhanced 生成并托管扫码，确认后 Enhanced 自动保存账号。
    app.post('/api/wx-login/enhanced/qr', async (req, res) => {
        const settings = enhancedQrSettings(res);
        if (!settings) return;
        const requestedProduct = typeof req.body?.product === 'string' ? req.body.product.trim().toLowerCase() : '';
        if (requestedProduct && !isEnhancedQrProduct(requestedProduct)) {
            return res.status(400).json({ ok: false, error: '不支持的 yyb 扫码渠道，请重新选择' });
        }
        // 未传 product 时回落登录设置里保存的渠道，而不是硬编码 pcmgr。
        const savedProduct = String(settings.enhancedProduct || '').trim().toLowerCase();
        try {
            const result = await createEnhancedQr({
                baseUrl: settings.enhancedBaseUrl,
                protocolToken: settings.enhancedProtocolToken,
                timeoutMs: qrTimeout(settings, 50_000),
                product: requestedProduct || (isEnhancedQrProduct(savedProduct) ? savedProduct : ENHANCED_QR_PRODUCT),
            });
            wxLoginRouteLogger.info('yyb 建码成功', {
                event: 'enhanced_qr_created',
                sessionId: result.sessionId,
                product: result.product,
                imageLength: result.imageBase64.length,
            });
            res.json({ ok: true, data: result });
        } catch (error: any) {
            wxLoginRouteLogger.error('yyb 建码失败', {
                event: 'enhanced_qr_failed',
                statusCode: Number(error?.status) || 0,
                message: String(error?.message || error),
            });
            enhancedErrorResponse(res, error);
        }
    });

    app.get('/api/wx-login/enhanced/qr/:sessionId/status', async (req, res) => {
        const settings = enhancedQrSettings(res);
        if (!settings) return;
        try {
            const result = await pollEnhancedQr({
                baseUrl: settings.enhancedBaseUrl,
                protocolToken: settings.enhancedProtocolToken,
                sessionId: String(req.params.sessionId || ''),
                timeoutMs: qrTimeout(settings, 45_000),
            });
            res.json({ ok: true, data: result });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    app.post('/api/wx-login/enhanced/qr/:sessionId/confirm', async (req, res) => {
        const settings = enhancedQrSettings(res);
        if (!settings) return;
        try {
            const account = await confirmEnhancedQr({
                baseUrl: settings.enhancedBaseUrl,
                protocolToken: settings.enhancedProtocolToken,
                sessionId: String(req.params.sessionId || ''),
                timeoutMs: qrTimeout(settings, 60_000),
            });
            res.json({ ok: true, data: { account } });
        } catch (error: any) {
            enhancedErrorResponse(res, error);
        }
    });

    app.post('/api/wx-login/enhanced/qr/:sessionId/cancel', async (req, res) => {
        const settings = enhancedQrSettings(res);
        if (!settings) return;
        await cancelEnhancedQr({
            baseUrl: settings.enhancedBaseUrl,
            protocolToken: settings.enhancedProtocolToken,
            sessionId: String(req.params.sessionId || ''),
            timeoutMs: settings.enhancedTimeoutMs,
        });
        res.json({ ok: true });
    });

    app.post('/api/wx-login/tasks', async (req, res) => {
        if (req.body?.app_id && req.body.app_id !== TARGET_APP_ID) return res.status(400).json({ ok: false, error: 'Unsupported app_id' });
        const requested = req.body?.channel;
        if (requested !== undefined && typeof requested !== 'string') return res.status(400).json({ ok: false, error: 'Unsupported channel' });
        if (typeof requested === 'string' && requested && !listChannels().some((item: any) => item.id === requested)) {
            return res.status(400).json({ ok: false, error: 'Unsupported channel' });
        }
        // 失效渠道在界面上已置灰，这里再挡一次，避免绕过前端拿到必然失败的二维码。
        if (typeof requested === 'string' && requested && !isChannelAvailable(requested)) {
            return res.status(400).json({ ok: false, error: '该扫码渠道已停用，请改用腾讯手游助手或雷电模拟器' });
        }
        try {
            const task = await createTask(typeof requested === 'string' ? requested : undefined);
            res.json({ ok: true, data: { ...publicTask(task), qr_url: `/api/wx-login/tasks/${task.id}/qr` } });
        } catch (error: any) {
            res.status(502).json({ ok: false, error: error.message });
        }
    });
    app.get('/api/wx-login/tasks/:taskId/qr', (req, res) => { const task = findTask(req, res); if (task) res.type('jpeg').send(task.qr); });
    app.delete('/api/wx-login/tasks/:taskId', (req, res) => {
        const task = tasks.get(String(req.params.taskId || ''));
        if (!task) return res.status(404).json({ ok: false, error: 'Login task not found or expired' });
        destroy(task);
        return res.json({ ok: true });
    });
    app.get('/api/wx-login/tasks/:taskId/status', async (req, res) => { const task = findTask(req, res); if (!task) return; try { if (!task.pending) task.pending = poll(task).finally(() => { task.pending = undefined; }); await task.pending; const data = publicTask(task); if (task.status === 'cancelled' || task.status === 'expired') destroy(task); res.json({ ok: true, data }); } catch (error: any) { task.status = 'failed'; destroy(task); res.status(502).json({ ok: false, error: error.message }); } });
    app.post('/api/wx-login/tasks/:taskId/confirm', async (req, res) => { const task = findTask(req, res); if (!task) return; try { if (!task.pending) task.pending = confirm(task).finally(() => { task.pending = undefined; }); await task.pending; res.json({ ok: true, data: publicTask(task) }); } catch (error: any) { task.status = 'failed'; destroy(task); res.status(502).json({ ok: false, error: error.message }); } });
    app.post('/api/wx-login/tasks/:taskId/code', async (req, res) => {
        const task = findTask(req, res);
        if (!task) return;
        try {
            const body: any = (req.body && typeof req.body === 'object') ? req.body : {};
            const accountId = String(body.account_id || body.accountId || '').trim();
            if (!task.pending) task.pending = consumeCode(task, accountId).finally(() => { task.pending = undefined; });
            await task.pending;
            // 续期凭据随 Code 一起下发：前端在新增/重新登录账号时一并提交，之后就能免扫码续期。
            const channel = getChannel(task.session.channel);
            const credential = {
                wxid: task.session.openid || '',
                refreshtoken: task.session.refreshtoken || '',
                accesstoken: task.session.accesstoken || '',
                loginBuffer: task.session.loginBuffer || '',
                expires_in: Number(task.session.expires_in) || 0,
                expires_at: Number(task.session.expires_at) || 0,
                wxCredentialRefreshedAt: Number(task.session.expires_at) ? Date.now() : 0,
                // 渠道随凭据一起落库：续期端点按渠道分派，一次性票据渠道跳过自动连回。
                wxLoginProvider: channel.id,
                canRefresh: channel.canRefresh,
                hostAppId: task.session.hostAppId || '',
                // 应用宝渠道的注册 guid 随凭据落库（审计与风控留痕），旧渠道为空串。
                wxLoginGuid: String(task.session.providerData?.guid || ''),
            };
            // 只要拿到长效凭证就写回：部分环境不回传 refreshtoken，
            // 但 loginBuffer 仍可直接换 Code，不能因为缺 refreshtoken 就丢掉整套凭据。
            let credentialSaveError = '';
            let codeSavedToAccount = false;
            if (accountId && (credential.refreshtoken || credential.loginBuffer)) {
                // 编辑重扫场景：直接把新凭据写回账号，避免只更新 Code 导致下次续期用旧 token。
                try {
                    store.addOrUpdateAccount({
                        id: accountId,
                        code: task.code,
                        wxid: credential.wxid,
                        refreshtoken: credential.refreshtoken,
                        accesstoken: credential.accesstoken,
                        loginBuffer: credential.loginBuffer,
                        wxLoginProvider: credential.wxLoginProvider,
                        wxLoginGuid: credential.wxLoginGuid,
                        expires_in: credential.expires_in,
                        expires_at: credential.expires_at,
                        wxCredentialRefreshedAt: credential.wxCredentialRefreshedAt,
                        wxCredentialLastAttemptAt: Date.now(),
                        wxCredentialRefreshError: '',
                    });
                    codeSavedToAccount = true;
                } catch (error: any) {
                    // 账号不存在时 addOrUpdateAccount 是静默跳过（不抛错），能走到这里
                    // 说明是写盘失败：长效凭据没落盘，重启后必然丢，不能回报成功让前端
                    // 以为免扫码续期已经生效。同时把原因落日志，别只靠前端 toast。
                    credentialSaveError = String((error && error.message) || error);
                    console.error(`[微信登录] 账号 ${accountId} 长效凭据保存失败：${credentialSaveError}`);
                }
            }
            // 告诉前端这次 Code 是否已经随长效凭据写回账号：编辑态重扫时
            // POST /api/accounts 会收到同一个 Code，不能因此被当成「用过旧码」拒绝。
            const data = { openid: task.session.openid, app_id: TARGET_APP_ID, code: task.code, nickname: task.session.nickname || '', credential, code_saved: codeSavedToAccount, err_msg: 'login:ok' };
            destroy(task);
            if (credentialSaveError) {
                return res.status(500).json({ ok: false, error: `凭据保存失败，请重试：${credentialSaveError}` });
            }
            res.json({ ok: true, data });
        } catch (error: any) {
            task.status = 'failed';
            destroy(task);
            res.status(502).json({ ok: false, error: error.message });
        }
    });
}
module.exports = { mountWxLoginRoutes };
