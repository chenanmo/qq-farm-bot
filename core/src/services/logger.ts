export {};
const fs = require('node:fs');
const path = require('node:path');
const { ensureDataDir } = require('../config/runtime-paths');

let winston: any = null;
try {
    winston = require('winston');
} catch {
    winston = null;
}

const DIAGNOSTIC_CODE_KEY_RE = /^(?:disconnect|close|error|http|status|exit|reason)Code$/i;
const SENSITIVE_KEY_RE = /code|token|password|passwd|auth|ticket|cookie|session/i;

function redactString(input: any): string {
    let text = String(input || '');
    text = text.replace(/([?&](?:code|token|ticket|password)=)[^&\s]+/gi, '$1[REDACTED]');
    text = text.replace(/(Bearer\s+)[\w.-]+/gi, '$1[REDACTED]');
    return text;
}

function sanitizeMeta(value: any, depth = 0): any {
    if (depth > 4) return '[Truncated]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactString(value);
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(v => sanitizeMeta(v, depth + 1));

    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
        if (DIAGNOSTIC_CODE_KEY_RE.test(k) && typeof v === 'number' && Number.isSafeInteger(v)) {
            out[k] = v;
        } else if (SENSITIVE_KEY_RE.test(String(k))) {
            out[k] = '[REDACTED]';
        } else {
            out[k] = sanitizeMeta(v, depth + 1);
        }
    }
    return out;
}

let logDirCache: string | null = null;
/** 当天日志写入流；日期变化时换到新文件，实现零点拆分。 */
const logStreams: { dateKey: string; combined: any; error: any } = { dateKey: '', combined: null, error: null };

const LOG_LEVEL_RANK: Record<string, number> = { error: 0, warn: 1, info: 2, http: 3, verbose: 4, debug: 5, silly: 6 };

function ensureLogDir(): string {
    if (logDirCache) return logDirCache;
    const dir = path.join(ensureDataDir(), 'logs');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    logDirCache = dir;
    return logDirCache;
}

/** 本地时区的 YYYY-MM-DD；日志按这个日期拆分。 */
function localDateKey(date = new Date()): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function currentLogLevel(): string {
    return String(process.env.LOG_LEVEL || 'info').toLowerCase();
}

function shouldWriteLevel(level: string): boolean {
    const threshold = LOG_LEVEL_RANK[currentLogLevel()] ?? LOG_LEVEL_RANK.info;
    const rank = LOG_LEVEL_RANK[String(level || '').toLowerCase()];
    return rank === undefined ? true : rank <= threshold;
}

function createLogStream(file: string): any {
    const stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', () => { /* 日志写盘失败不影响业务 */ });
    return stream;
}

/** 跨天后关闭旧流、打开当天的新文件；文件名 combined-YYYY-MM-DD.log。 */
function ensureLogStreams(now = new Date()): typeof logStreams {
    const key = localDateKey(now);
    if (key === logStreams.dateKey && logStreams.combined && logStreams.error) return logStreams;
    try { logStreams.combined?.end(); } catch {}
    try { logStreams.error?.end(); } catch {}
    const dir = ensureLogDir();
    logStreams.dateKey = key;
    logStreams.combined = createLogStream(path.join(dir, `combined-${key}.log`));
    logStreams.error = createLogStream(path.join(dir, `error-${key}.log`));
    return logStreams;
}

/** 写一条 JSON 日志到当天文件；error 级同时写 error-YYYY-MM-DD.log。 */
function appendDailyLog(level: string, moduleName: string, message: string, meta: any): void {
    if (!shouldWriteLevel(level)) return;
    try {
        const now = new Date();
        const streams = ensureLogStreams(now);
        const payload: Record<string, any> = {
            ...sanitizeMeta(meta || {}),
            level,
            message: redactString(message),
            timestamp: now.toISOString(),
            module: moduleName,
        };
        const line = `${JSON.stringify(payload)}\n`;
        streams.combined.write(line);
        if (level === 'error') streams.error.write(line);
    } catch {
        // ignore file write errors
    }
}

interface ModuleLogger {
    info: (message: string, meta?: any) => void;
    warn: (message: string, meta?: any) => void;
    error: (message: string, meta?: any) => void;
    debug: (message: string, meta?: any) => void;
}

function createConsoleFallback(moduleName: string): ModuleLogger {
    const write = (level: string, message: string, meta: any) => {
        const ts = new Date().toISOString();
        const safeMsg = redactString(message);
        const safeMeta = sanitizeMeta(meta);
        appendDailyLog(level, moduleName, safeMsg, safeMeta);
        if (safeMeta && Object.keys(safeMeta).length > 0) {
            console.warn(`[${ts}] [${level}] [${moduleName}] ${safeMsg} ${JSON.stringify(safeMeta)}`);
        } else {
            console.warn(`[${ts}] [${level}] [${moduleName}] ${safeMsg}`);
        }
    };
    return {
        info: (message: string, meta?: any) => write('info', message, meta),
        warn: (message: string, meta?: any) => write('warn', message, meta),
        error: (message: string, meta?: any) => write('error', message, meta),
        debug: (message: string, meta?: any) => write('debug', message, meta),
    };
}

let rootLogger: any = null;

function getRootLogger(): any {
    if (rootLogger) return rootLogger;

    if (!winston) {
        rootLogger = null;
        return rootLogger;
    }

    const dataDir = ensureDataDir();
    const logDir = path.join(dataDir, 'logs');
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

    const level = String(process.env.LOG_LEVEL || 'info').toLowerCase();
    const { combine, timestamp, errors, json, colorize, printf } = winston.format;

    rootLogger = winston.createLogger({
        level,
        defaultMeta: { app: 'qq-farm-bot' },
        transports: [
            new winston.transports.Console({
                format: combine(
                    colorize(),
                    timestamp(),
                    errors({ stack: true }),
                    printf((info: any) => {
                        const moduleName = info.module ? `[${info.module}] ` : '';
                        const msg = redactString(info.message || '');
                        const meta = { ...info };
                        delete meta.level;
                        delete meta.message;
                        delete meta.timestamp;
                        delete meta.app;
                        delete meta.module;
                        const safeMeta = sanitizeMeta(meta);
                        const hasMeta = safeMeta && Object.keys(safeMeta).length > 0;
                        return `${info.timestamp} [${info.level}] ${moduleName}${msg}${hasMeta ? ` ${JSON.stringify(safeMeta)}` : ''}`;
                    }),
                ),
            }),
        ],
    });

    return rootLogger;
}

function createModuleLogger(moduleName = 'app'): ModuleLogger {
    const moduleTag = String(moduleName || 'app');
    const root = getRootLogger();
    if (!root) return createConsoleFallback(moduleTag);

    const child = root.child({ module: moduleTag });
    return {
        info(message: string, meta = {}) {
            child.info(redactString(message), sanitizeMeta(meta));
            appendDailyLog('info', moduleTag, message, meta);
        },
        warn(message: string, meta = {}) {
            child.warn(redactString(message), sanitizeMeta(meta));
            appendDailyLog('warn', moduleTag, message, meta);
        },
        error(message: string, meta = {}) {
            child.error(redactString(message), sanitizeMeta(meta));
            appendDailyLog('error', moduleTag, message, meta);
        },
        debug(message: string, meta = {}) {
            child.debug(redactString(message), sanitizeMeta(meta));
            appendDailyLog('debug', moduleTag, message, meta);
        },
    };
}

module.exports = {
    createModuleLogger,
    sanitizeMeta,
    redactString,
};
