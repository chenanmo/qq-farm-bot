#!/usr/bin/env node
/**
 * 计算游戏通信容器（host）的源码指纹。
 * 只包含 session-host / gateway-worker 及其运行时依赖，避免后端、前端改动触发 host 升级提示。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const HOST_FILES = [
    'packages/session-contract/package.json',
    'packages/session-contract/tsconfig.json',
    'core/tsconfig.json',
    'core/src/utils/tsdk.wasm',
    'core/src/utils/tsdk-wx.wasm',
    'core/src/utils/client-profile.ts',
    'core/src/utils/crypto-wasm.ts',
    'core/src/utils/gateway-token.ts',
    'core/src/utils/keepalive-policy.ts',
    'core/src/utils/low-priority-gate.ts',
    'core/src/utils/network.ts',
    'core/src/utils/proto.ts',
    'core/src/utils/request-context.ts',
    'core/src/utils/request-pressure.ts',
    'core/src/utils/request-priority.ts',
    'core/src/utils/tsdk-runtime.ts',
    'core/src/utils/utils.ts',
    'core/src/config/config.ts',
    'core/src/config/gameConfig.ts',
    'core/src/config/runtime-paths.ts',
    'core/src/config/sell-conditions.ts',
    'core/src/services/ace.ts',
    'core/src/services/level-forecast.ts',
    'core/src/services/logger.ts',
    'core/src/services/scheduler.ts',
    'core/src/services/stats.ts',
    'core/src/services/status.ts',
    'tools/record-build.cjs',
];

const HOST_DIRS = [
    'packages/session-contract/src',
    'core/src/session',
    'core/src/proto',
    'core/src/gameConfig',
];

function listFiles(relPath) {
    const abs = path.join(REPO_ROOT, relPath);
    if (!fs.existsSync(abs)) return [];
    const stat = fs.statSync(abs);
    if (stat.isFile()) return [relPath];
    if (!stat.isDirectory()) return [];
    const files = [];
    const pending = [abs];
    while (pending.length) {
        const dir = pending.pop();
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const child = path.join(dir, entry.name);
            if (entry.isDirectory()) pending.push(child);
            else if (entry.isFile()) files.push(path.relative(REPO_ROOT, child).split(path.sep).join('/'));
        }
    }
    return files;
}

function collectFiles() {
    const all = new Set();
    for (const rel of HOST_FILES) {
        if (fs.existsSync(path.join(REPO_ROOT, rel))) all.add(rel);
    }
    for (const dir of HOST_DIRS) {
        for (const file of listFiles(dir)) all.add(file);
    }
    return [...all].sort();
}

function computeHostFingerprint() {
    const hash = crypto.createHash('sha256');
    for (const rel of collectFiles()) {
        hash.update(rel);
        hash.update('\0');
        hash.update(fs.readFileSync(path.join(REPO_ROOT, rel)));
        hash.update('\0');
    }
    return hash.digest('hex').slice(0, 32);
}

if (require.main === module) {
    const fingerprint = computeHostFingerprint();
    const args = process.argv.slice(2);
    const writeIndex = args.indexOf('--write');
    if (writeIndex >= 0) {
        const target = args[writeIndex + 1];
        if (!target) {
            console.error('Usage: node tools/host-fingerprint.cjs [--write <file>]');
            process.exit(2);
        }
        const out = path.resolve(process.cwd(), target);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, fingerprint, 'utf8');
    }
    if (writeIndex < 0) console.log(fingerprint);
}

module.exports = { computeHostFingerprint, collectFiles, HOST_FILES, HOST_DIRS };
