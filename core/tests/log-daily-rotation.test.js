const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('日志按本地日期拆分为 combined-YYYY-MM-DD / error-YYYY-MM-DD', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqfarm-log-'));
    const previous = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = dir;
    try {
        // logger 首次 require 时会缓存数据目录，测试进程里必须先设环境变量。
        const { createModuleLogger } = require('../dist/services/logger');
        const log = createModuleLogger('log-test');
        log.info('daily info', { event: 'daily_info' });
        log.error('daily error', { event: 'daily_error' });

        const logsDir = path.join(dir, 'logs');
        await new Promise(resolve => setTimeout(resolve, 250));
        const now = new Date();
        const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const combined = path.join(logsDir, `combined-${key}.log`);
        const errorFile = path.join(logsDir, `error-${key}.log`);
        assert.equal(fs.existsSync(combined), true, `缺少 ${combined}`);
        assert.equal(fs.existsSync(errorFile), true, `缺少 ${errorFile}`);
        assert.equal(fs.existsSync(path.join(logsDir, 'combined.log')), false, '不应再写未拆分的 combined.log');

        const combinedText = fs.readFileSync(combined, 'utf8');
        const errorText = fs.readFileSync(errorFile, 'utf8');
        assert.match(combinedText, /daily info/);
        assert.match(combinedText, /daily error/);
        assert.match(errorText, /daily error/);
        assert.doesNotMatch(errorText, /daily info/);
    }
    finally {
        if (previous === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
