const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const dockerUpdater = require('../dist/services/docker-updater');

function tempStateDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'qqfarm-updater-'));
}

function writeState(dir, state) {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
}

test('Docker 更新器状态：正常展示 host 待升级并支持确认和忽略', () => {
    const dir = tempStateDir();
    try {
        writeState(dir, {
            updatedAt: 1000,
            lastCheckAt: 900,
            app: {
                currentRevision: 'app-current',
                latestRevision: 'app-latest',
                updateAvailable: false,
                updating: false,
                autoUpdate: true,
            },
            host: {
                currentFingerprint: 'host-old',
                latestFingerprint: 'host-new',
                latestRevision: 'abcdef1234567890',
                updateAvailable: true,
                upgrading: false,
                pending: {
                    fromFingerprint: 'host-old',
                    toFingerprint: 'host-new',
                    toImageId: 'sha256:new',
                    toRevision: 'abcdef1234567890',
                    detectedAt: 800,
                },
            },
        });

        const initial = dockerUpdater.getDockerUpdaterStatus({ stateDir: dir });
        assert.equal(initial.available, true);
        assert.equal(initial.host.pending.toFingerprint, 'host-new');
        assert.equal(initial.host.showPrompt, true);
        assert.equal(initial.host.canApprove, true);
        assert.equal(initial.host.approvalRequested, false);

        const approved = dockerUpdater.approveHostUpdate({ stateDir: dir, now: () => 2000 });
        assert.equal(approved.host.approvalRequested, true);
        assert.equal(approved.host.showPrompt, false);
        assert.equal(approved.host.canApprove, false);
        const request = JSON.parse(fs.readFileSync(path.join(dir, dockerUpdater.REQUEST_FILENAME), 'utf8'));
        assert.equal(request.targetFingerprint, 'host-new');
        assert.equal(request.targetImageId, 'sha256:new');

        fs.rmSync(path.join(dir, dockerUpdater.REQUEST_FILENAME), { force: true });
        const dismissed = dockerUpdater.dismissHostUpdate({ stateDir: dir, now: () => 3000 });
        assert.equal(dismissed.host.showPrompt, false);
        assert.equal(dismissed.host.dismissedFingerprint, 'host-new');
        const dismissFile = JSON.parse(fs.readFileSync(path.join(dir, dockerUpdater.DISMISS_FILENAME), 'utf8'));
        assert.equal(dismissFile.fingerprint, 'host-new');

        // 新的 host 指纹出现时，之前忽略的旧指纹不应继续隐藏提示。
        writeState(dir, {
            host: {
                currentFingerprint: 'host-old',
                latestFingerprint: 'host-newer',
                updateAvailable: true,
                pending: {
                    fromFingerprint: 'host-old',
                    toFingerprint: 'host-newer',
                    toImageId: 'sha256:newer',
                    toRevision: '999999999999',
                    detectedAt: 4000,
                },
            },
        });
        const next = dockerUpdater.getDockerUpdaterStatus({ stateDir: dir });
        assert.equal(next.host.pending.toFingerprint, 'host-newer');
        assert.equal(next.host.showPrompt, true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Docker 更新器状态：没有待升级时确认接口返回业务错误', () => {
    const dir = tempStateDir();
    try {
        writeState(dir, { host: { pending: null, updateAvailable: false } });
        assert.throws(() => dockerUpdater.approveHostUpdate({ stateDir: dir }), (error) => {
            assert.equal(error.code, 'NO_PENDING_HOST_UPDATE');
            return true;
        });
        const status = dockerUpdater.getDockerUpdaterStatus({ stateDir: dir });
        assert.equal(status.host.showPrompt, false);
        assert.equal(status.host.canApprove, false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('host 指纹脚本输出稳定的 32 位标识', () => {
    const fingerprint = require('../../tools/host-fingerprint.cjs');
    const first = fingerprint.computeHostFingerprint();
    const second = fingerprint.computeHostFingerprint();
    assert.match(first, /^[0-9a-f]{32}$/);
    assert.equal(first, second);
    assert.ok(fingerprint.collectFiles().includes('core/src/session/host.ts'));
    assert.ok(fingerprint.collectFiles().includes('packages/session-contract/src/constants.ts'));
});

test('更新器回滚镜像引用正确处理 registry 端口和标签', async () => {
    const updater = await import(pathToFileURL(path.resolve(__dirname, '../../tools/docker-updater.mjs')).href);
    assert.equal(updater.rollbackImageRef('chendarkdevil/qqfarm-app:latest'), 'chendarkdevil/qqfarm-app:rollback');
    assert.equal(updater.rollbackImageRef('chendarkdevil/qqfarm-app'), 'chendarkdevil/qqfarm-app:rollback');
    assert.equal(updater.rollbackImageRef('registry.example.com:5000/ns/app:latest'), 'registry.example.com:5000/ns/app:rollback');
});

test('手动更新 app：写入请求文件，更新中拒绝重复提交', () => {
    const dir = tempStateDir();
    try {
        const requested = dockerUpdater.requestAppUpdate({ stateDir: dir });
        const file = path.join(dir, dockerUpdater.APP_REQUEST_FILENAME);
        assert.ok(fs.existsSync(file));
        const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.ok(payload.requestId);
        assert.equal(requested.app.updating, false);

        writeState(dir, { app: { updating: true } });
        assert.throws(() => dockerUpdater.requestAppUpdate({ stateDir: dir }), (error) => {
            assert.equal(error.code, 'APP_UPDATE_IN_PROGRESS');
            return true;
        });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('更新器 compose 文件名：默认候选可覆盖，找不到时给出目录内容', async () => {
    const updater = await import(pathToFileURL(path.resolve(__dirname, '../../tools/docker-updater.mjs')).href);
    const previous = process.env.COMPOSE_FILE;
    try {
        process.env.COMPOSE_FILE = 'compose.prod.yml';
        assert.equal(updater.resolveComposeFile(), path.join(updater.STACK_VIEW_DIR, 'compose.prod.yml'));
        delete process.env.COMPOSE_FILE;
        assert.deepEqual(updater.COMPOSE_FILE_CANDIDATES, ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']);
        // 容器内没有该目录时，报错必须说明查找过的文件名，而不是笼统的 no such file。
        assert.throws(() => updater.resolveComposeFile(), (error) => {
            assert.match(error.message, /找不到 compose 文件|没有 compose 文件/);
            return true;
        });
    } finally {
        if (previous === undefined) delete process.env.COMPOSE_FILE;
        else process.env.COMPOSE_FILE = previous;
    }
});
