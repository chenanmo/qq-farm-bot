# 游戏资源获取与更新（作物 / 牧场 / 活动 / 餐厅）

> 用途：以后官方出新作物、新牧场、新活动（含餐厅）时，照这份文档自己把官方配置和图片拉下来。
> 生成时间：2026-12-29。参考来源：本仓库 `tools/`、`docs/tools.md`，以及上游 muyuewang/qq-farm-bot-li 在 12-28 提交的 QQ 餐厅（`9f4a0dc8`~`6a9ef6e2`）所用管线。

---

## 1. 总原则

所有静态游戏数据/图片都来自官方微信小程序 `wx5306c5978fdb76e4` 的 CDN，**不猜 URL、不占位**：

1. 反编译官方小程序包，得到 `src/settings.*.json` —— 里面写了 CDN 基址、每个 Cocos bundle 的**名字**和**版本号**。
2. 拉 bundle 的 manifest：`https://cdn-resource.nqf.qq.com/release/remote/<bundle>/config.<版本>.json`。
3. 按 manifest 解析资源：
   - `paths[索引]` = 资源路径（Cocos 风格，如 `gui/texture/...`）；
   - `uuids[索引]` = 压缩 UUID（22 字符 Cocos 编码，需转标准 36 位 UUID）；
   - `versions.native` = `[索引, hash, 索引, hash, ...]` 扁平数组（不是按索引直接取）。
4. 拼图片 URL：`.../release/remote/<bundle>/native/<uuid 前两位>/<uuid>.<hash>.png`。
5. 还要跟 `redirect` / `deps` 找最终 owner bundle（配置里带 `bundle_name` 时只在那个 bundle 匹配，避免同名混用）。

`settings.*.json` 目前默认路径：`D:\wxsource\wx5306c5978fdb76e4-code`（反编译源码目录）。这份源码不在仓库里，也不在本机时，所有下载工具都跑不起来——要么重新解包 `.wxapkg`（可从远程机 `WeChatAppEx` 缓存或官方包拿），要么找一份 `settings.*.json` 传入 `--source`。

---

## 2. 各内容用哪个工具（本仓库 `tools/`）

| 内容 | 工具 | 说明 |
|---|---|---|
| 农场/牧场配置表（ItemInfo、Plant、RoleLevel、Land、MutantEffect、BuffCfg、Illustrated 等） | `tools/download-game-config.js` | `mainscene` bundle，前缀 `config/`；牧场资源包加 `--bundle mcRes`（前缀 `mcconfig/`）。其余配置写 `allconfig/` |
| 作物/物品/种子/动物图标 | `tools/download-game-images.js` | 读 `ItemInfo.json` / `Plant.json`：`icon_res` 非空走 `cc.SpriteFrame`→`cc.ImageAsset`；空则用 `asset_name`（有 `bundle_name` 用该 bundle 的 `texture/<asset_name>`，如动物；否则 `model/v4/<asset_name>_Seed`）。输出 `<id>.png`，附 `download-images-report.json` |
| 变异作物图 | `tools/download-mutant-images.js` | 按 MutantEffect 配置定位 |
| 旅行/藏品图（来自上游） | `tools/download-travel-assets.js` | `extraRes` bundle，按 `WANTED_DIRS` 白名单筛 `manifest.paths`，落地 `web/public/activity-assets/chuanshu/` |
| 餐厅素材（450 菜 + 115 家具 + 8 道具 + 13 UI） | **无脚本**（上游未提交） | 上游已把图放进 `web/public/restaurant-assets/`；要刷新就得照 `download-travel-assets.js` 复制一份，换 bundle 名/版本/输出目录 |

> 参考实现：`tools/download-travel-assets.js` 里的 `decodeCocosUuid`、`pairMap`、URL 拼法可直接复用。

---

## 3. 餐厅（QQ 餐厅）资源的实际来源结论

- 上游在 12-28 的餐厅系列提交里**没有**新增下载脚本。
- 配置数据：`core/src/services/restaurant/catalog.ts`（`export = {...}`，含菜系、菜品类型/等级/价格/成本/利润/经验/描述/配料）和 `web/src/data/restaurantCatalog.json`，来自官方配置表；`web/public/restaurant-assets/meta.json` 是菜品/家具的名称、类型、菜系与图标路径索引。
- 图片：按 Cocos bundle manifest 的 path→uuid→hash 从 `cdn-resource.nqf.qq.com` 下载后按游戏 ID 命名，放在 `web/public/restaurant-assets/{dishes,furniture,items,ui}/`。
- **缺口**：餐厅素材在哪个 bundle、manifest 版本号多少，上游没记。要刷新必须从当前 `settings.*.json` 里找。

---

## 4. 自己更新时怎么做（清单）

1. 解包当前官方小程序（或从远程机缓存取包），拿到 `settings.*.json`。
2. 刷新配置：`node tools/download-game-config.js --source <解包目录> --output tools/json`；牧场加 `--bundle mcRes`。
3. 对比 `tools/json` 与 `core/src/gameConfig/` 的差异，人工确认后合并（保留本地补充字段）。
4. 刷新图片：`node tools/download-game-images.js --input tools/json --output tools/img --source <解包目录>`；变异图同理。
5. 活动/旅行/餐厅：在 `settings.*.json` 里找对应 bundle 名与版本，照 `download-travel-assets.js` 写/改脚本，按 `manifest.paths` 白名单筛图。
6. 验证：检查 PNG 签名/尺寸；前端资源引用路径是否命中；跑相关测试和 `vue-tsc`。

---

## 5. 协议提取（不是资源，但同属「自己更新」）

完整流程在 [`new-activity-playbook.md`](./new-activity-playbook.md) §3，要点：

1. 自己抓包（Reqable 抓 WSS，一次抓包只做一个动作、动作间隔 3–5 秒、抓完整会话含登录+心跳）。
2. `pnpm build:core` 后解码：`pnpm -C core exec tsx ../tools/decode-latest-protocols.js <抓包目录> --all --shape`；脚本保留未知字段，原型是 `core/src/proto/*.proto` 里按解码结果补字段号。
3. 活动命令先看 `ActivityService.Operate` 的 cmd / `operate_type`，回包槽位通常是 `100 + cmd`（91→191、92→192…）。
4. 状态语义靠差分抓包 + 动作前后 diff + 数值对账（成交价/余额必须和界面/回包一致），不靠猜；抓包解码与字段语义的经验样例见 `yishuhuanfu-20261125.md`、`travel-protocols.md`。

## 6. TSDK 更新（登录/心跳底座）

完整约定见 [`tsdk-runtime.md`](./tsdk-runtime.md) 与 [`new-activity-playbook.md`](./new-activity-playbook.md) §6，执行要点：

1. 触发：只有游戏大版本换 TSDK 才需要（登录失败、TSDK 校验/初始化报错、导出缺失）；普通活动更新不用动。
2. 取文件：从新解包目录取 `tsdk.wasm`（QQ）与 `tsdk-wx.wasm`（微信）——QQ 在 `%APPDATA%\QQEX\miniapp\temps\miniapp_src\<APPID>_...\tsdk\`，微信在 Applet 缓存；版本串看同目录 `game.js`。两平台必须分开、不能混用。
3. 改校验：`sha256sum` 两个 wasm，更新 `core/src/utils/tsdk-runtime.ts` 的 `TSDK_BUILDS`（file/version/sha256 三件套成对改）。
4. 验证：离线初始化、`tsdk-transform-regression` 加解密往返、ACE 日志「新版 TSDK 初始化成功」；详见 `tsdk-runtime.md` 的检查清单与历史验证记录。
5. 固定参数（QQ/微信 AppID、`TSDK_GAME_ID=3167`、`TSDK_APP_KEY='0'`）除非官方明确改了不要动。

## 7. 注意

- 不要根据 ID 猜 URL，也不要模糊匹配/占位图兜底；manifest 里找不到就记录下来。
- 涉及 TSDK 时版本号与 wasm 必须成对更新。
- 上游停更或不提交资源脚本，不代表管线不可复用；每次只需补当前 `settings.*.json`。
