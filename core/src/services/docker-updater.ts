export {};
/**
 * Docker 三容器部署的更新器状态读写。
 * updater 容器维护 state.json，后端只读状态并写入用户确认/忽略请求文件。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getRuntimePaths } = require('../config/runtime-paths');
const { writeJsonFileAtomic } = require('./json-db');

const STATE_FILENAME = 'state.json';
const REQUEST_FILENAME = 'host-upgrade.request.json';
const DISMISS_FILENAME = 'host-upgrade.dismiss.json';
const APP_REQUEST_FILENAME = 'app-update.request.json';

interface DockerUpdaterOptions {
    stateDir?: string;
    now?: () => number;
}

interface HostPendingUpdate {
    fromFingerprint: string;
    toFingerprint: string;
    toImageId: string;
    toRevision: string;
    detectedAt: number;
}

interface UpdaterStateFile {
    version?: number;
    updatedAt?: number;
    lastCheckAt?: number;
    lastError?: string;
    app?: Record<string, any>;
    host?: Record<string, any>;
}

function updaterError(message: string, statusCode = 400, code = 'DOCKER_UPDATER_ERROR'): Error {
    return Object.assign(new Error(message), { statusCode, code });
}

function resolveUpdaterStateDir(explicit?: string): string {
    if (explicit) return path.resolve(explicit);
    const configured = String(process.env.FARM_UPDATER_STATE_DIR || '').trim();
    if (configured) return path.resolve(configured);
    const runtimeDir = getRuntimePaths().runtimeDir;
    return path.resolve(runtimeDir, '..', 'updater');
}

function readJsonFile(filePath: string): any {
    try {
        if (!fs.existsSync(filePath)) return null;
        const raw = fs.readFileSync(filePath, 'utf8');
        if (!raw.trim()) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function normalizePending(raw: any): HostPendingUpdate | null {
    if (!raw || typeof raw !== 'object') return null;
    const toFingerprint = String(raw.toFingerprint || '').trim();
    const toImageId = String(raw.toImageId || '').trim();
    if (!toFingerprint && !toImageId) return null;
    return {
        fromFingerprint: String(raw.fromFingerprint || ''),
        toFingerprint,
        toImageId,
        toRevision: String(raw.toRevision || ''),
        detectedAt: Number(raw.detectedAt) || 0,
    };
}

function buildStatus(stateDir: string) {
    const stateFile = path.join(stateDir, STATE_FILENAME);
    const requestFile = path.join(stateDir, REQUEST_FILENAME);
    const dismissFile = path.join(stateDir, DISMISS_FILENAME);
    const state: UpdaterStateFile = readJsonFile(stateFile) || {};
    const appRaw = state.app && typeof state.app === 'object' ? state.app : {};
    const hostRaw = state.host && typeof state.host === 'object' ? state.host : {};
    const pending = normalizePending(hostRaw.pending);
    const request = readJsonFile(requestFile);
    const dismiss = readJsonFile(dismissFile);
    const dismissedMatches = Boolean(
        pending
        && dismiss
        && String(dismiss.fingerprint ?? '') === String(pending.toFingerprint ?? ''),
    );
    const dismissedFingerprint = dismissedMatches
        ? String(dismiss.fingerprint ?? '')
        : String(hostRaw.dismissedFingerprint || '');
    const upgrading = hostRaw.upgrading === true;
    const approvalRequested = Boolean(
        pending
        && request
        && String(request.targetFingerprint || '') === pending.toFingerprint,
    );
    const showPrompt = Boolean(
        pending
        && !upgrading
        && !approvalRequested
        && dismissedFingerprint !== pending.toFingerprint,
    );
    const hasState = fs.existsSync(stateFile) || Boolean(process.env.FARM_UPDATER_STATE_DIR);
    return {
        available: hasState,
        runningInDocker: process.env.FARM_RELEASE_ID === 'docker' || fs.existsSync('/.dockerenv'),
        stateDir,
        updatedAt: Number(state.updatedAt) || 0,
        lastCheckAt: Number(state.lastCheckAt) || 0,
        lastError: String(state.lastError || ''),
        app: {
            service: String(appRaw.service || 'app'),
            container: String(appRaw.container || 'qqfarm-app'),
            image: String(appRaw.image || ''),
            currentImageId: String(appRaw.currentImageId || ''),
            currentRevision: String(appRaw.currentRevision || ''),
            latestImageId: String(appRaw.latestImageId || ''),
            latestRevision: String(appRaw.latestRevision || ''),
            updateAvailable: appRaw.updateAvailable === true,
            updating: appRaw.updating === true,
            autoUpdate: appRaw.autoUpdate !== false,
            blockedReason: String(appRaw.blockedReason || ''),
            lastResult: String(appRaw.lastResult || ''),
            lastError: String(appRaw.lastError || ''),
            updatedAt: Number(appRaw.updatedAt) || 0,
        },
        host: {
            service: String(hostRaw.service || 'host'),
            container: String(hostRaw.container || 'qqfarm-host'),
            image: String(hostRaw.image || ''),
            currentImageId: String(hostRaw.currentImageId || ''),
            currentFingerprint: String(hostRaw.currentFingerprint || ''),
            latestImageId: String(hostRaw.latestImageId || ''),
            latestFingerprint: String(hostRaw.latestFingerprint || ''),
            latestRevision: String(hostRaw.latestRevision || ''),
            updateAvailable: hostRaw.updateAvailable === true,
            upgrading,
            pending,
            dismissedFingerprint,
            approvalRequested,
            showPrompt,
            canApprove: Boolean(pending && !upgrading && !approvalRequested),
            lastResult: String(hostRaw.lastResult || ''),
            lastError: String(hostRaw.lastError || ''),
            updatedAt: Number(hostRaw.updatedAt) || 0,
        },
    };
}

function getDockerUpdaterStatus(options: DockerUpdaterOptions = {}) {
    return buildStatus(resolveUpdaterStateDir(options.stateDir));
}

function approveHostUpdate(options: DockerUpdaterOptions = {}) {
    const stateDir = resolveUpdaterStateDir(options.stateDir);
    const status = buildStatus(stateDir);
    if (!status.host.pending) throw updaterError('当前没有待升级的游戏通信服务', 409, 'NO_PENDING_HOST_UPDATE');
    if (status.host.upgrading) throw updaterError('游戏通信服务正在升级中，请稍候', 409, 'HOST_UPGRADE_IN_PROGRESS');
    if (status.host.approvalRequested) return status;
    const now = options.now ? options.now() : Date.now();
    writeJsonFileAtomic(path.join(stateDir, REQUEST_FILENAME), {
        requestId: crypto.randomUUID(),
        targetFingerprint: status.host.pending.toFingerprint,
        targetImageId: status.host.pending.toImageId,
        requestedAt: now,
    });
    return buildStatus(stateDir);
}

function dismissHostUpdate(options: DockerUpdaterOptions = {}) {
    const stateDir = resolveUpdaterStateDir(options.stateDir);
    const status = buildStatus(stateDir);
    if (!status.host.pending) return status;
    const now = options.now ? options.now() : Date.now();
    writeJsonFileAtomic(path.join(stateDir, DISMISS_FILENAME), {
        fingerprint: status.host.pending.toFingerprint,
        dismissedAt: now,
    });
    return buildStatus(stateDir);
}

function requestAppUpdate(options: DockerUpdaterOptions = {}) {
    const stateDir = resolveUpdaterStateDir(options.stateDir);
    const status = buildStatus(stateDir);
    if (status.app.updating) throw updaterError('app 容器正在更新中，请稍候', 409, 'APP_UPDATE_IN_PROGRESS');
    const now = options.now ? options.now() : Date.now();
    writeJsonFileAtomic(path.join(stateDir, APP_REQUEST_FILENAME), {
        requestId: crypto.randomUUID(),
        requestedAt: now,
    });
    return buildStatus(stateDir);
}

module.exports = {
    STATE_FILENAME,
    REQUEST_FILENAME,
    DISMISS_FILENAME,
    APP_REQUEST_FILENAME,
    resolveUpdaterStateDir,
    getDockerUpdaterStatus,
    approveHostUpdate,
    dismissHostUpdate,
    requestAppUpdate,
};
