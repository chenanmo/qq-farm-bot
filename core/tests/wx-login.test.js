const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { WxLoginService } = require('../dist/services/wx-login/service');

test('WeChat confirm fetches user info and uses nick_name for the session nickname', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    const callbackHeaders = new Headers();
    callbackHeaders.append('set-cookie', 'openid=openid-value; Path=/');
    callbackHeaders.append('set-cookie', 'accesstoken=access-token-value; Path=/');
    callbackHeaders.append('set-cookie', 'refreshtoken=refresh-token-value; Path=/');
    const responses = [
        { body: '{}', headers: callbackHeaders },
        { body: JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: ['login-buffer'] } } } }), headers: new Headers() },
        { body: JSON.stringify({ code: 0, nick_name: 'wechat-nickname', head_img_url: 'https://example.test/avatar.jpg' }), headers: new Headers() },
    ];

    global.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const response = responses.shift();
        assert.notEqual(response, undefined);
        return {
            status: 200,
            headers: response.headers,
            arrayBuffer: async () => Buffer.from(response.body),
        };
    };

    try {
        const session = {
            cookies: new Map(),
            uuid: 'uuid',
            oauthCode: 'oauth-code',
        };

        await new WxLoginService().confirm(session);

        assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
            '/pc_yyb/pcyyb_oauth',
            '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth',
            '/pc_yyb/pcyyb_get_user_info',
        ]);
        assert.equal(new Headers(calls[0].init.headers).get('cookie'), null);
        assert.match(new Headers(calls[1].init.headers).get('cookie'), /openid=openid-value/);
        assert.equal(session.nickname, 'wechat-nickname');
        const infoHeaders = calls[2].init.headers;
        const timestamp = infoHeaders.get('Ual-Access-Timestamp');
        const nonce = infoHeaders.get('Ual-Access-Nonce');
        assert.equal(infoHeaders.get('Ual-Access-Access-Token'), 'access-token-value');
        assert.equal(infoHeaders.get('Ual-Access-Openid'), 'openid-value');
        assert.equal(
            infoHeaders.get('Ual-Access-Signature'),
            crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex'),
        );
    }
    finally {
        global.fetch = originalFetch;
    }
});
