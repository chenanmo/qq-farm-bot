#!/usr/bin/env node
/**
 * Docker 部署更新器：
 * - 自动检查并更新 app 容器（后端+前端）
 * - host 容器（游戏连接）只检测并写入待确认状态，用户确认后才重建
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STACK_VIEW_DIR = '/app/host-stack';
const COMPOSE_FILE_CANDIDATES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const STATE_DIR = process.env.FARM_UPDATER_STATE_DIR || '/app/updater';
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const REQUEST_FILE = path.join(STATE_DIR, 'host-upgrade.request.json');
const DISMISS_FILE = path.join(STATE_DIR, 'host-upgrade.dismiss.json');
const APP_REQUEST_FILE = path.join(STATE_DIR, 'app-update.request.json');

const APP_SERVICE = process.env.APP_SERVICE || 'app';
const HOST_SERVICE = process.env.HOST_SERVICE || 'host';
const APP_CONTAINER = process.env.APP_CONTAINER || 'qqfarm-app';
const HOST_CONTAINER = process.env.HOST_CONTAINER || 'qqfarm-host';
const APP_IMAGE = process.env.APP_IMAGE || 'chendarkdevil/qqfarm-app:latest';
const HOST_IMAGE = process.env.HOST_IMAGE || 'chendarkdevil/qqfarm-host:latest';
const CHECK_INTERVAL_MS = positiveNumber(process.env.UPDATE_CHECK_INTERVAL_MS, 10 * 60 * 1000);
const INITIAL_DELAY_MS = positiveNumber(process.env.UPDATE_INITIAL_DELAY_MS, 15 * 1000);
const HEALTH_TIMEOUT_MS = positiveNumber(process.env.UPDATE_HEALTH_TIMEOUT_MS, 90 * 1000);
const AUTO_UPDATE_APP = String(process.env.AUTO_UPDATE_APP || 'true').toLowerCase() !== 'false';

function positiveNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function log(message, extra) {
    const suffix = extra === undefined ? '' : ` ${JSON.stringify(extra)}`;
    console.log(`[updater] ${new Date().toISOString()} ${message}${suffix}`);
}

function docker(args, options = {}) {
    const timeoutMs = options.timeoutMs || 120_000;
    const result = spawnSync('docker', args, {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
    });
    const stdout = String(result.stdout || '').trim();
    const stderr = String(result.stderr || '').trim();
    if (result.error) {
        if (options.allowFailure) return { ok: false, stdout, stderr: result.error.message };
        throw result.error;
    }
    const ok = result.status === 0;
    if (!ok && !options.allowFailure) {
        throw new Error(`docker ${args.slice(0, 3).join(' ')} 失败: ${stderr || stdout || `exit ${result.status}`}`);
    }
    return { ok, stdout, stderr };
}

function parseJson(text, fallback = null) {
    if (!text) return fallback;
    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

function dockerJson(args) {
    const result = docker([...args, '--format', '{{json .}}'], { allowFailure: true });
    return result.ok ? parseJson(result.stdout) : null;
}

export function inspectContainer(name) {
    const info = dockerJson(['inspect', name]);
    if (!info || typeof info !== 'object') return null;
    const labels = (info.Config && info.Config.Labels && typeof info.Config.Labels === 'object')
        ? info.Config.Labels
        : {};
    return {
        name,
        imageId: String(info.Image || ''),
        state: String(info.State?.Status || ''),
        health: String(info.State?.Health?.Status || ''),
        labels,
        mounts: Array.isArray(info.Mounts) ? info.Mounts : [],
        info,
    };
}

function inspectImage(imageRef) {
    const info = dockerJson(['image', 'inspect', imageRef]);
    if (!info || typeof info !== 'object') return null;
    const labels = (info.Config && info.Config.Labels && typeof info.Config.Labels === 'object')
        ? info.Config.Labels
        : {};
    return { id: String(info.Id || ''), labels };
}

function imageIdOf(imageRef) {
    const result = docker(['image', 'inspect', imageRef, '--format', '{{.Id}}'], { allowFailure: true });
    return result.ok ? result.stdout : '';
}

export function rollbackImageRef(imageRef) {
    const slash = imageRef.lastIndexOf('/');
    const colon = imageRef.lastIndexOf(':');
    if (colon > slash) return `${imageRef.slice(0, colon)}:rollback`;
    return `${imageRef}:rollback`;
}

function pullImage(imageRef) {
    log('拉取镜像', { image: imageRef });
    const result = docker(['pull', imageRef], { timeoutMs: 300_000 });
    return result.stdout;
}

function tagImage(source, target) {
    return docker(['tag', source, target], { allowFailure: true }).ok;
}

function resolveHostStackDir() {
    const explicit = String(process.env.HOST_STACK_DIR || '').trim();
    if (explicit) return path.resolve(explicit);
    const self = inspectContainer(process.env.UPDATER_CONTAINER || os.hostname());
    const mount = self?.mounts.find(item => item && item.Destination === STACK_VIEW_DIR);
    if (mount?.Source) return String(mount.Source);
    if (COMPOSE_FILE_CANDIDATES.some(name => fs.existsSync(path.join(STACK_VIEW_DIR, name))))
        throw new Error(`无法确定宿主机上的 compose 目录，请设置 HOST_STACK_DIR（挂载源: ${STACK_VIEW_DIR}）`);
    throw new Error('未找到挂载的 compose 目录 /app/host-stack');
}

function resolveComposeProjectName(hostStackDir) {
    const configured = String(process.env.COMPOSE_PROJECT_NAME || '').trim();
    if (configured) return configured;
    for (const containerName of [APP_CONTAINER, HOST_CONTAINER]) {
        const label = inspectContainer(containerName)?.labels['com.docker.compose.project'];
        if (label) return String(label);
    }
    const basename = path.basename(hostStackDir).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return basename || 'qq-farm';
}

function listDirNames(dir) {
    try {
        return fs.readdirSync(dir).filter(name => !name.startsWith('.')).slice(0, 20);
    } catch {
        return [];
    }
}

export function resolveComposeFile() {
    const configured = String(process.env.COMPOSE_FILE || '').trim();
    if (configured) return path.join(STACK_VIEW_DIR, configured);
    for (const name of COMPOSE_FILE_CANDIDATES) {
        const candidate = path.join(STACK_VIEW_DIR, name);
        if (fs.existsSync(candidate)) return candidate;
    }
    const entries = listDirNames(STACK_VIEW_DIR);
    const tried = COMPOSE_FILE_CANDIDATES.join('、');
    if (!entries.length)
        throw new Error(`${STACK_VIEW_DIR} 为空或未挂载，找不到 compose 文件（查找过 ${tried}）`);
    throw new Error(`${STACK_VIEW_DIR} 下没有 compose 文件（查找过 ${tried}），目录内容: ${entries.join(', ')}`);
}

function buildComposeCommand(args, hostStackDir, projectName) {
    const composeFile = resolveComposeFile();
    const envFile = path.join(STACK_VIEW_DIR, '.env');
    const cmd = [
        'compose',
        '-f', composeFile,
        '--project-directory', hostStackDir,
        '--project-name', projectName,
    ];
    if (fs.existsSync(envFile)) cmd.push('--env-file', envFile);
    cmd.push(...args);
    return cmd;
}

function runCompose(hostStackDir, args, options = {}) {
    const projectName = options.projectName || resolveComposeProjectName(hostStackDir);
    const result = docker(buildComposeCommand(args, hostStackDir, projectName), { timeoutMs: options.timeoutMs || 180_000 });
    if (result.stdout) log('compose', { args: args.join(' '), output: result.stdout.slice(-500) });
    return result;
}

function containerSummary(container) {
    if (!container) return null;
    return {
        exists: true,
        imageId: container.imageId,
        state: container.state,
        health: container.health,
        revision: String(container.labels['org.opencontainers.image.revision'] || ''),
        fingerprint: String(container.labels['farm.host.fingerprint'] || ''),
        ipcVersion: String(container.labels['farm.session.ipc.version'] || ''),
    };
}

export async function waitContainerHealthy(containerName, timeoutMs = HEALTH_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const current = inspectContainer(containerName);
        if (current?.state === 'running' && (current.health === 'healthy' || !current.health))
            return true;
        await sleep(2000);
    }
    return false;
}

function createDefaultState() {
    return {
        version: 1,
        updatedAt: 0,
        lastCheckAt: 0,
        lastError: '',
        app: {
            service: APP_SERVICE,
            container: APP_CONTAINER,
            image: APP_IMAGE,
            currentImageId: '',
            currentRevision: '',
            latestImageId: '',
            latestRevision: '',
            updateAvailable: false,
            updating: false,
            autoUpdate: AUTO_UPDATE_APP,
            blockedReason: '',
            lastAttemptImageId: '',
            lastResult: '',
            lastError: '',
            updatedAt: 0,
        },
        host: {
            service: HOST_SERVICE,
            container: HOST_CONTAINER,
            image: HOST_IMAGE,
            currentImageId: '',
            currentFingerprint: '',
            latestImageId: '',
            latestFingerprint: '',
            latestRevision: '',
            updateAvailable: false,
            pending: null,
            upgrading: false,
            dismissedFingerprint: '',
            lastResult: '',
            lastError: '',
            updatedAt: 0,
        },
    };
}

function normalizeState(raw) {
    const base = createDefaultState();
    const source = raw && typeof raw === 'object' ? raw : {};
    const appRaw = source.app && typeof source.app === 'object' ? source.app : {};
    const hostRaw = source.host && typeof source.host === 'object' ? source.host : {};
    return {
        ...base,
        ...source,
        app: { ...base.app, ...appRaw },
        host: {
            ...base.host,
            ...hostRaw,
            pending: hostRaw.pending && typeof hostRaw.pending === 'object' ? hostRaw.pending : null,
        },
    };
}

function readJsonFile(filePath, fallback = null) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return fallback;
    }
}

function writeJsonAtomic(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, filePath);
    } finally {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    }
}

function readState() {
    return normalizeState(readJsonFile(STATE_FILE, null));
}

function writeState(state) {
    state.updatedAt = Date.now();
    writeJsonAtomic(STATE_FILE, state);
}

function removeFile(filePath) {
    try { fs.unlinkSync(filePath); } catch {}
}

function errorMessage(error) {
    return String(error?.message || error || 'unknown error');
}

async function updateApp(state, hostStackDir, running, latest) {
    const rollbackRef = rollbackImageRef(APP_IMAGE);
    if (running?.imageId) tagImage(running.imageId, rollbackRef);
    state.app.updating = true;
    state.app.blockedReason = '';
    state.app.lastError = '';
    state.app.lastResult = '';
    writeState(state);
    log('开始更新 app 容器', { from: running?.imageId || '', to: latest.id, revision: latest.labels['org.opencontainers.image.revision'] || '' });
    try {
        runCompose(hostStackDir, ['up', '-d', '--no-deps', '--force-recreate', APP_SERVICE], { timeoutMs: 180_000 });
        const healthy = await waitContainerHealthy(APP_CONTAINER, HEALTH_TIMEOUT_MS);
        if (!healthy) throw new Error('app 容器健康检查超时');
        const current = containerSummary(inspectContainer(APP_CONTAINER));
        state.app.currentImageId = current?.imageId || latest.id;
        state.app.currentRevision = current?.revision || String(latest.labels['org.opencontainers.image.revision'] || '');
        state.app.latestImageId = latest.id;
        state.app.latestRevision = String(latest.labels['org.opencontainers.image.revision'] || '');
        state.app.updateAvailable = false;
        state.app.lastAttemptImageId = '';
        state.app.lastResult = 'success';
        state.app.updatedAt = Date.now();
        log('app 容器更新成功', { imageId: state.app.currentImageId });
    } catch (error) {
        const reason = errorMessage(error);
        log('app 容器更新失败', { error: reason });
        state.app.lastError = reason;
        state.app.lastResult = 'failed';
        state.app.lastAttemptImageId = latest.id;
        if (tagImage(rollbackRef, APP_IMAGE)) {
            try {
                log('尝试回滚 app 容器到上一版本');
                runCompose(hostStackDir, ['up', '-d', '--no-deps', '--force-recreate', APP_SERVICE], { timeoutMs: 180_000 });
                const rolledBackHealthy = await waitContainerHealthy(APP_CONTAINER, HEALTH_TIMEOUT_MS);
                const current = containerSummary(inspectContainer(APP_CONTAINER));
                if (current) {
                    state.app.currentImageId = current.imageId;
                    state.app.currentRevision = current.revision;
                }
                state.app.lastResult = rolledBackHealthy ? 'rolled_back' : 'rollback_failed';
                if (!rolledBackHealthy) state.app.lastError = `${reason}；回滚后健康检查仍未通过`;
                log('app 容器回滚完成', { healthy: rolledBackHealthy, imageId: state.app.currentImageId });
            } catch (rollbackError) {
                state.app.lastResult = 'rollback_failed';
                state.app.lastError = `${reason}；回滚失败: ${errorMessage(rollbackError)}`;
            }
        }
    } finally {
        state.app.updating = false;
        state.app.updatedAt = Date.now();
        writeState(state);
    }
}

async function updateHost(state, hostStackDir) {
    const pending = state.host.pending;
    if (!pending || state.host.upgrading) return;
    const running = inspectContainer(HOST_CONTAINER);
    const currentImageId = running?.imageId || state.host.currentImageId;
    state.host.upgrading = true;
    state.host.lastError = '';
    state.host.lastResult = '';
    writeState(state);
    log('用户确认升级 host 容器', { from: state.host.currentFingerprint, to: pending.toFingerprint, imageId: pending.toImageId });
    const rollbackRef = rollbackImageRef(HOST_IMAGE);
    try {
        if (currentImageId) tagImage(currentImageId, rollbackRef);
        // 保证 compose 使用的 latest 指向已确认的目标镜像，而不是检查后发现的其他镜像。
        if (pending.toImageId && imageIdOf(HOST_IMAGE) !== pending.toImageId) {
            if (!tagImage(pending.toImageId, HOST_IMAGE)) {
                pullImage(HOST_IMAGE);
                if (pending.toImageId && imageIdOf(HOST_IMAGE) !== pending.toImageId)
                    throw new Error('目标 host 镜像已被覆盖，请等待下一次检查');
            }
        }
        runCompose(hostStackDir, ['up', '-d', '--no-deps', '--force-recreate', HOST_SERVICE], { timeoutMs: 180_000 });
        const healthy = await waitContainerHealthy(HOST_CONTAINER, HEALTH_TIMEOUT_MS);
        if (!healthy) throw new Error('host 容器健康检查超时');
        const current = containerSummary(inspectContainer(HOST_CONTAINER));
        state.host.currentImageId = current?.imageId || pending.toImageId || '';
        state.host.currentFingerprint = current?.fingerprint || pending.toFingerprint || '';
        state.host.latestImageId = pending.toImageId || state.host.latestImageId;
        state.host.latestFingerprint = pending.toFingerprint || state.host.latestFingerprint;
        state.host.updateAvailable = false;
        state.host.pending = null;
        state.host.dismissedFingerprint = '';
        state.host.lastResult = 'success';
        state.host.updatedAt = Date.now();
        removeFile(REQUEST_FILE);
        removeFile(DISMISS_FILE);
        log('host 容器更新成功', { fingerprint: state.host.currentFingerprint });
    } catch (error) {
        const reason = errorMessage(error);
        log('host 容器更新失败', { error: reason });
        state.host.lastError = reason;
        state.host.lastResult = 'failed';
        if (tagImage(rollbackRef, HOST_IMAGE)) {
            try {
                log('尝试回滚 host 容器到上一版本');
                runCompose(hostStackDir, ['up', '-d', '--no-deps', '--force-recreate', HOST_SERVICE], { timeoutMs: 180_000 });
                const rolledBackHealthy = await waitContainerHealthy(HOST_CONTAINER, HEALTH_TIMEOUT_MS);
                const current = containerSummary(inspectContainer(HOST_CONTAINER));
                if (current) {
                    state.host.currentImageId = current.imageId;
                    state.host.currentFingerprint = current.fingerprint;
                }
                state.host.lastResult = rolledBackHealthy ? 'rolled_back' : 'rollback_failed';
                if (!rolledBackHealthy) state.host.lastError = `${reason}；回滚后健康检查仍未通过`;
                log('host 容器回滚完成', { healthy: rolledBackHealthy });
            } catch (rollbackError) {
                state.host.lastResult = 'rollback_failed';
                state.host.lastError = `${reason}；回滚失败: ${errorMessage(rollbackError)}`;
            }
        }
        // 升级失败后保留 pending，方便用户再次确认。
        removeFile(REQUEST_FILE);
    } finally {
        state.host.upgrading = false;
        state.host.updatedAt = Date.now();
        writeState(state);
    }
}

async function processControlRequests(state, hostStackDir) {
    const dismiss = readJsonFile(DISMISS_FILE);
    if (dismiss && state.host.pending
        && String(dismiss.fingerprint ?? '') === String(state.host.pending.toFingerprint ?? '')) {
        state.host.dismissedFingerprint = String(dismiss.fingerprint ?? '');
    }
    const request = readJsonFile(REQUEST_FILE);
    if (!request || !state.host.pending || state.host.upgrading) return;
    const target = String(request.targetFingerprint || '').trim();
    if (!target || target === String(state.host.pending.toFingerprint)) {
        await updateHost(state, hostStackDir);
    } else {
        log('忽略已过期的 host 升级请求', { request: target, pending: state.host.pending.toFingerprint });
        removeFile(REQUEST_FILE);
    }
}

async function checkApp(state, hostStackDir) {
    const running = inspectContainer(APP_CONTAINER);
    state.app.currentImageId = running?.imageId || '';
    state.app.currentRevision = String(running?.labels['org.opencontainers.image.revision'] || '');
    pullImage(APP_IMAGE);
    const latest = inspectImage(APP_IMAGE);
    if (!latest?.id) throw new Error(`无法读取 app 镜像信息: ${APP_IMAGE}`);
    const latestRevision = String(latest.labels['org.opencontainers.image.revision'] || '');
    const latestIpc = String(latest.labels['farm.session.ipc.version'] || '');
    state.app.latestImageId = latest.id;
    state.app.latestRevision = latestRevision;
    state.app.autoUpdate = AUTO_UPDATE_APP;
    const updateAvailable = Boolean(latest.id && latest.id !== state.app.currentImageId);
    state.app.updateAvailable = updateAvailable;
    if (!updateAvailable) {
        state.app.blockedReason = '';
        state.app.lastAttemptImageId = '';
        return;
    }
    const host = inspectContainer(HOST_CONTAINER);
    const hostIpc = String(host?.labels['farm.session.ipc.version'] || '');
    if (latestIpc && hostIpc && latestIpc !== hostIpc) {
        state.app.blockedReason = `新版后端需要游戏连接服务 IPC v${latestIpc}（当前 host 为 v${hostIpc}），需先确认升级 host`;
        return;
    }
    if (!AUTO_UPDATE_APP) {
        state.app.blockedReason = '自动更新已关闭';
        return;
    }
    if (state.app.lastAttemptImageId === latest.id
        && ['failed', 'rolled_back', 'rollback_failed'].includes(state.app.lastResult)) {
        state.app.blockedReason = '上次自动更新失败，等待新的 app 镜像';
        return;
    }
    await updateApp(state, hostStackDir, running, latest);
}

async function checkHost(state) {
    const running = inspectContainer(HOST_CONTAINER);
    state.host.currentImageId = running?.imageId || '';
    state.host.currentFingerprint = String(running?.labels['farm.host.fingerprint'] || '');
    pullImage(HOST_IMAGE);
    const latest = inspectImage(HOST_IMAGE);
    if (!latest?.id) throw new Error(`无法读取 host 镜像信息: ${HOST_IMAGE}`);
    const latestFingerprint = String(latest.labels['farm.host.fingerprint'] || '');
    const latestRevision = String(latest.labels['org.opencontainers.image.revision'] || '');
    state.host.latestImageId = latest.id;
    state.host.latestFingerprint = latestFingerprint;
    state.host.latestRevision = latestRevision;
    const changed = state.host.currentFingerprint && latestFingerprint
        ? state.host.currentFingerprint !== latestFingerprint
        : Boolean(latest.id && latest.id !== state.host.currentImageId);
    state.host.updateAvailable = changed;
    if (!changed) {
        state.host.pending = null;
        state.host.dismissedFingerprint = '';
        return;
    }
    const previous = state.host.pending;
    if (!previous
        || String(previous.toFingerprint || '') !== latestFingerprint
        || String(previous.toImageId || '') !== latest.id) {
        state.host.pending = {
            fromFingerprint: state.host.currentFingerprint,
            toFingerprint: latestFingerprint,
            toImageId: latest.id,
            toRevision: latestRevision,
            detectedAt: Date.now(),
        };
        state.host.dismissedFingerprint = '';
        log('发现 host 容器更新，等待用户确认', { from: state.host.currentFingerprint, to: latestFingerprint });
    }
}

async function forceAppUpdate(state, hostStackDir) {
    const running = inspectContainer(APP_CONTAINER);
    pullImage(APP_IMAGE);
    const latest = inspectImage(APP_IMAGE);
    if (!latest?.id) throw new Error(`无法读取 app 镜像信息: ${APP_IMAGE}`);
    state.app.latestImageId = latest.id;
    state.app.latestRevision = String(latest.labels['org.opencontainers.image.revision'] || '');
    if (running?.imageId && latest.id === running.imageId) {
        state.app.updateAvailable = false;
        state.app.blockedReason = '';
        return;
    }
    await updateApp(state, hostStackDir, running, latest);
}

async function runTick(state, hostStackDir) {
    state.lastError = '';
    state.lastCheckAt = Date.now();
    await processControlRequests(state, hostStackDir);
    if (readJsonFile(APP_REQUEST_FILE)) {
        removeFile(APP_REQUEST_FILE);
        try {
            await forceAppUpdate(state, hostStackDir);
        } catch (error) {
            state.app.lastError = errorMessage(error);
            state.app.lastResult = 'failed';
            log('手动更新 app 失败', { error: state.app.lastError });
        }
    }
    try {
        await checkApp(state, hostStackDir);
    } catch (error) {
        state.lastError = errorMessage(error);
        log('检查 app 更新失败', { error: state.lastError });
    }
    try {
        await checkHost(state);
    } catch (error) {
        state.lastError = state.lastError ? `${state.lastError}；${errorMessage(error)}` : errorMessage(error);
        log('检查 host 更新失败', { error: errorMessage(error) });
    }
    writeState(state);
}

async function main() {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    let stopping = false;
    const stop = () => { stopping = true; };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    let hostStackDir = '';
    log('更新器启动', {
        stateDir: STATE_DIR,
        appImage: APP_IMAGE,
        hostImage: HOST_IMAGE,
        autoUpdateApp: AUTO_UPDATE_APP,
        checkIntervalMs: CHECK_INTERVAL_MS,
    });
    if (INITIAL_DELAY_MS > 0) await sleep(INITIAL_DELAY_MS);
    while (!stopping) {
        try {
            if (!hostStackDir) {
                hostStackDir = resolveHostStackDir();
                try { fs.mkdirSync(hostStackDir, { recursive: true }); } catch {}
            }
            const state = readState();
            await runTick(state, hostStackDir);
        } catch (error) {
            log('更新检查循环异常', { error: errorMessage(error) });
            try {
                const state = readState();
                state.lastError = errorMessage(error);
                state.lastCheckAt = Date.now();
                writeState(state);
            } catch {}
            // 目录解析失败时下次循环重新解析。
            if (/compose|HOST_STACK_DIR/i.test(errorMessage(error))) hostStackDir = '';
        }
        for (let waited = 0; waited < CHECK_INTERVAL_MS && !stopping; waited += 1000) {
            await sleep(Math.min(1000, CHECK_INTERVAL_MS - waited));
            // 手动更新 / 确认升级 host 的请求不排队等满一个检查周期。
            if (fs.existsSync(APP_REQUEST_FILE) || fs.existsSync(REQUEST_FILE) || fs.existsSync(DISMISS_FILE)) break;
        }
    }
    log('更新器已停止');
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
    main().catch((error) => {
        console.error('[updater] 启动失败', error);
        process.exit(1);
    });
}

export {
    createDefaultState,
    normalizeState,
    readState,
    writeState,
    processControlRequests,
    checkApp,
    checkHost,
    updateApp,
    updateHost,
    STACK_VIEW_DIR,
    COMPOSE_FILE_CANDIDATES,
    STATE_DIR,
    REQUEST_FILE,
    DISMISS_FILE,
    APP_REQUEST_FILE,
    STATE_FILE,
    APP_IMAGE,
    HOST_IMAGE,
    APP_SERVICE,
    HOST_SERVICE,
    APP_CONTAINER,
    HOST_CONTAINER,
};
