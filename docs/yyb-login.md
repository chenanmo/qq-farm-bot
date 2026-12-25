# yyb 登录（Enhanced 托管扫码）

> 功能位置：设置 → 系统设置 → 登录设置；使用入口：添加/编辑账号 → 微信扫码登录 → yyb登录。
> 目标 AppID：`wx5306c5978fdb76e4`（QQ 农场微信端）。QQ 端仍走 NapCat，与本功能无关。

## 1. 概述

yyb 登录让本项目把微信扫码交给用户自建的 [YYB-Go-Enhanced](https://github.com/525815266/YYB-Go-Enhanced) 处理：

- 二维码由 Enhanced 生成并托管；
- 扫码成功后 Enhanced 自己保存并激活微信账号；
- 本项目用该账号向 Enhanced 换取农场小程序 Code，再按现有流程添加/重登账号；
- 本项目账号与 Enhanced 账号建立绑定，之后可直接取码，无需再次扫码。

**所有对 Enhanced 的请求都由后端发出**，浏览器只访问本项目的 `/api/wx-login/enhanced/*`；令牌不会下发到前端。

## 2. 配置

登录设置新增字段（旧配置文件自动补默认值）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enhancedEnabled` | `false` | 开启 yyb 登录；未开启时微信扫码页的 yyb 选项不可选 |
| `enhancedBaseUrl` | `''` | Enhanced 地址，如 `http://192.168.1.10:8000`，只允许 http/https |
| `enhancedProtocolToken` | `''` | 调 `/wxapp/getCode` 与 `/wx/qrcodeauth` 的令牌 |
| `enhancedIntegrationToken` | `''` | 调 `/integration/accounts` 的令牌（账号列表/存活检测） |
| `enhancedRef` | `''` | 默认账号 ref（数字 ID 优先，否则 OpenID） |
| `enhancedProduct` | `pcmgr` | yyb 默认扫码渠道（pcmgr/appstore/gameassist/ldplayer/qbbrowser）；登录弹窗切换后持久化，重启保留 |
| `enhancedTimeoutMs` | `15000` | 普通请求超时；扫码轮询/确认会按需要放宽 |
| `enhancedMinIntervalMs` | `3000` | 同一 ref 的最小取码间隔 |

- `GET /api/settings/login-config` 返回令牌时只给掩码 `********`；
- 保存时令牌留空或回传掩码表示保留原值；
- 保存页提供「测试连接」，优先用 integration token 读取账号列表，否则探测 `/health`。

## 3. 数据流

```
浏览器 ──POST /api/wx-login/enhanced/qr──▶ 本项目后端 ──POST /wx/qrcodeauth──▶ Enhanced
       ◀── { session_id, image_base64 } ──        ◀── 二维码 data URI ───
浏览器 ──GET  .../qr/:sid/status────────▶ 后端 ──GET  /wx/qrcodeauth/:sid/poll──▶ Enhanced
浏览器 ──POST .../qr/:sid/confirm───────▶ 后端 ──POST /wx/qrcodeauth/:sid/confirm──▶ Enhanced
                                                （Enhanced 保存并激活账号）
浏览器 ──POST /api/wx-login/enhanced/code─▶ 后端 ──POST /wxapp/getCode────────▶ Enhanced
       ◀── { code, openid } ──
```

二维码以 base64 data URI 返回，浏览器不会去请求 Enhanced 的图片地址。若 Enhanced 只返回 `image_url`（部分版本不返回 `image_base64`），后端会带 protocol token 下载图片再转 base64；两者都没有时错误里会列出实际返回字段，便于核对 Enhanced 版本。

建码请求默认携带 `product`（取登录设置 `enhancedProduct`，出厂默认 `pcmgr` 腾讯电脑管家扫码渠道）：Enhanced v0.3.22 的 `appstore` 渠道在 `pcyyb_oauth` 回调仍可能返回 403 `-107`（设备标识无效或未登记），`pcmgr` 走独立换票接口，不经过 `pcyyb_oauth`。登录弹窗中选择「yyb登录」时可在「yyb 扫码渠道」下拉切换 `pcmgr` / `appstore` / `gameassist` / `ldplayer` / `qbbrowser`，由后端通过 `GET /api/wx-login/enhanced/products` 返回渠道列表（`default_product` 即登录设置里保存的渠道），并在建码时校验白名单；切换后通过 `POST /api/wx-login/enhanced/product` 持久化到登录设置，下次打开弹窗或刷新页面时下拉显示切换后的渠道，未切换时仍为 `pcmgr`。

## 4. 登录流程

1. 微信扫码登录默认选中「yyb登录」（未配置 Enhanced 时自动回退为原生微信扫码，yyb 选项禁用并提示去设置）。
2. 新建账号或未绑定 YYB 的账号选择 yyb 扫码渠道（默认取登录设置 `enhancedProduct`，出厂默认 `pcmgr` 腾讯电脑管家；弹窗内切换会持久化）后，后端建码，前端展示二维码，每 1.2 秒轮询一次；编辑已绑定账号时先查询 Enhanced 账号状态，只有 Enhanced 明确返回 `expired` / `session_only` 或用户手动点击「刷新二维码」才重新建码。
3. 状态：`pending` 等待扫码、`scanned` 已扫码待确认、`authorized`（含 Enhanced 的 `confirmed` 归一）已授权、`cancelled/expired` 失效。
4. `authorized` 后后端调用 confirm，Enhanced 返回账号 `{ id, openid, nickname, status }`。
5. 后端用 `ref=id` 调 `/wxapp/getCode` 取农场 Code。
6. 添加/更新账号并写入绑定：`enhancedRef`（Enhanced 账号 id）、`enhancedOpenid`。
7. 关闭弹窗或切换方式时，前端调用 cancel 清理 Enhanced 会话。

## 5. 绑定与后续取码

- 编辑已绑定账号时，yyb 登录页显示「用已绑定账号取码」，直接使用 `enhancedRef` 取 Code，无需扫码。
- 已绑定账号且 Enhanced 未明确报告失效（存活、未检测或状态读取失败）时，进入 yyb 登录页不会自动调出二维码，只展示绑定状态；需要重新扫码时由用户手动点击「刷新二维码」。
- 通过原生微信扫码、手动 Code 或 QQ 扫码更新账号时，会清空该账号的 `enhancedRef` / `enhancedOpenid`，避免下次仍沿用上一次的 YYB 绑定。
- 账号卡片显示 `YYB · 存活 / 已失效 / 需补授权 / 未检测`，数据来自 `GET /api/wx-login/enhanced/accounts`（Enhanced v0.3.22 的 `session_only` 显示为「需补授权」，`unknown` 显示为「未检测」）。
- 存活时账号卡片显示「YYB 获取最新 Code」按钮：后端取码后更新账号并自动重登；已失效会提示重新扫码绑定。
- 未配置 integration token 时无法检测存活，显示「未检测」，按钮仍可手动尝试；此时同样不会自动调出二维码。

## 6. 面板接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/wx-login/enhanced/qr` | 创建 Enhanced 扫码会话 |
| GET | `/api/wx-login/enhanced/qr/:sid/status` | 轮询扫码状态 |
| POST | `/api/wx-login/enhanced/qr/:sid/confirm` | 确认登录并取回 Enhanced 账号 |
| POST | `/api/wx-login/enhanced/qr/:sid/cancel` | 取消会话 |
| POST | `/api/wx-login/enhanced/code` | 按 ref 获取微信小程序 Code |
| GET | `/api/wx-login/enhanced/accounts` | 账号列表与存活状态 |
| GET | `/api/wx-login/enhanced/products` | yyb 扫码渠道列表；`default_product` 为登录设置保存的渠道 |
| POST | `/api/wx-login/enhanced/product` | 持久化登录弹窗切换的 yyb 扫码渠道（只更新 `enhancedProduct`） |
| POST | `/api/wx-login/enhanced/test` | 测试地址/令牌 |

取码示例：

```http
POST /api/wx-login/enhanced/code
{ "ref": "1", "app_id": "wx5306c5978fdb76e4" }

{ "ok": true, "data": { "code": "...", "openid": "...", "app_id": "...", "source": "enhanced" } }
```

## 7. 错误映射

| 情况 | 提示 |
| --- | --- |
| 网络错误/超时 | 无法连接 Enhanced，请检查地址、端口和网络 |
| 401 | Enhanced 令牌无效，请检查 protocol token / integration token |
| 403 | Enhanced 拒绝了该请求，请检查 AppID 白名单或风控状态 |
| 404 | 取码：找不到该账号 ref；扫码：会话已失效，请重新获取二维码 |
| 409 | 取码：账号需要重新扫码；扫码：会话异常/取消/确认未完成，提示重新获取二维码 |
| 422 | Enhanced v0.3.21+ 扫码回调失败（`retryable=false`）：直接展示原因并提示重新获取二维码 |
| 429 | Enhanced 本地限流，请 N 秒后重试（读 Retry-After / retry_after） |
| 502 | 取码：上游未返回 code；扫码：透出 Enhanced 设备登记/扫码失败原因 |
| 503 | Enhanced 集成接口未启用，请配置 YYB_INTEGRATION_TOKEN |
| 非 JSON | Enhanced 返回了非 JSON，请检查地址、反向代理和 HTTPS 配置 |
| 信封 code ≠ 0 | 优先展示 Enhanced 返回的 msg |

## 8. 安全与约束

- 令牌只保存在服务端配置，接口返回掩码；日志不打印令牌与 Code。
- Code 一次性、短时效：不缓存、不跨请求复用；同一 ref 并发请求单飞。
- 限速只记录「最近一次取码时间」；429 按 Retry-After 退避。
- 不依赖 Enhanced 的 loginBuffer，也不修改 Enhanced 仓库或要求其新增协议。
- 未配置 Enhanced 时，原有微信扫码 + 本地 native 取码完全不受影响。

## 9. 已知限制

- 若 Enhanced 只配置了 integration token，二维码建码仍需要 `/wx/qrcodeauth`；该接口在 Enhanced 侧由 protocol token 保护（未设置令牌时开放）。因此建议同时配置 protocol token。
- 存活状态只反映 Enhanced 账号列表里的 `status`，不保证农场 Code 一定能取到。
- 真实扫码与取码依赖用户环境，仓库内测试只覆盖协议封装与错误映射。
