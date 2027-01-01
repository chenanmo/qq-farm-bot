const crypto = require('node:crypto');

export type RequestDropReason = 'duplicate' | 'superseded';
export type RequestDropCode = 'REQUEST_DUPLICATE_DROPPED' | 'REQUEST_SUPERSEDED';

export class RequestDroppedError extends Error {
    code: RequestDropCode;
    key: string;
    reason: RequestDropReason;
    dropped = true;
    detail?: string;

    constructor(reason: RequestDropReason, key: string, detail?: string) {
        const code: RequestDropCode = reason === 'superseded' ? 'REQUEST_SUPERSEDED' : 'REQUEST_DUPLICATE_DROPPED';
        super(`${reason === 'superseded' ? '请求已被更高优先级/最新请求取代' : '重复请求已丢弃'}${detail ? `: ${detail}` : ''}`);
        this.name = 'RequestDroppedError';
        this.code = code;
        this.reason = reason;
        this.key = key;
        this.detail = detail;
    }
}

function isRequestDropped(error: any): boolean {
    return !!error && (error.dropped === true
        || error.name === 'RequestDroppedError'
        || error.code === 'REQUEST_DUPLICATE_DROPPED'
        || error.code === 'REQUEST_SUPERSEDED');
}

/** 同步生成稳定的内容 key：account 作用域 + service + method + 请求体 SHA-256（可叠加 intentId）。 */
function requestContentKey(scope: string, serviceName: string, methodName: string, bodyBytes: any, intentId?: string): string {
    const body = Buffer.isBuffer(bodyBytes) ? bodyBytes : Buffer.from(bodyBytes || '');
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    return `${scope || 'unknown'}|${serviceName}|${methodName}|${hash}${intentId ? `|intent:${intentId}` : ''}`;
}

module.exports = { RequestDroppedError, isRequestDropped, requestContentKey };
