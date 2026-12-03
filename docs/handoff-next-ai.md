# QQ 农场机器人：AI 交接文档

> 生成日期：2026-12-01
> 目标仓库：`https://github.com/chenanmo/qq-farm-bot`（本地克隆：`E:\程序开发\gpt\qqfarm-claude\chenanmo`）
> 参考上游：`https://github.com/muyuewang/qq-farm-bot-li`（本地克隆：`E:\程序开发\gpt\qqfarm-claude\muyue-li`）
> 分支：`master`（已与 `origin/master` 同步）

---

## 0. 用户偏好与边界（重要）

1. **同步上游时默认不要改界面**。用户明确说过「除了功能，界面不要改，其他都更新适配」。
   - 协议、服务、数据、worker、后台接口可以同步；
   - 前端页面、设置页重构、上新 UI 卡片需先征得用户同意。
2. 保留本项目（chenanmo）已有的自定义修正，不要盲目覆盖成上游实现。典型例子：
   - 以薯换福「蜜薯」物品 ID 与上游一致用 `1032`（不是 `40307` 红薯，40307 是作物收获物，不是活动要卖的蜜薯）；
   - 活动物品图标有本地 `ACTIVITY_ITEM_IMAGE_PATHS`（`1032` → 本地 `sweet-potato.svg`）；
   - 以薯换福规则文案用本地 `yshfRules` 解析。
3. 提交时使用仓库原有身份风格，通过 `git -c user.name=... -c user.email=... commit` 临时指定，**不要修改用户 git 配置**。
4. 用户会要求「检查/修复」而不是大改；改动尽量小、可回滚，并补回归测试。
5. 用户使用中文交流；回答用中文，简洁说明根因、改了什么、怎么验证。

---

## 1. 项目结构速查

- `core/`：Node.js + TypeScript 后端（CommonJS 输出），worker 单账号进程。
- `web/`：Vue 3 + Vite + Pinia + UnoCSS 前端。
- `core/src/proto/`：protobuf 定义（关键：`activitypb.proto`、`giftcode.proto`）。
- `core/src/config/config.ts`：协议版本、设备、时区等运行时配置。
- `core/src/config/gameConfig.ts`：游戏静态配置加载与查询。
- `core/src/gameConfig/`：Plant/ItemInfo/Illustrated/Buff/EventPlants 等 JSON 与图标。
- `core/src/services/activity-center/`：活动中心各活动服务。
- `core/src/services/friend/`：好友巡查、宠物缓存、凌晨捣乱、访问策略。
- `core/src/services/ranch/`：牧场巡查、牧场每日福利、任务、市场等。
- `core/src/core/worker.ts`：单账号调度器、API 分发、状态上报。
- `core/src/runtime/data-provider.ts`：主进程 -> worker API 桥。
- `core/src/controllers/admin/`：管理端 HTTP 路由。
- `web/src/views/Dashboard.vue`：总览。
- `web/src/views/RanchOverview.vue`：牧场概览（牧场主页）。
- `web/src/components/ranch/RanchAnimalsPanel.vue`：我的牧场/动物详情。
- `web/src/components/ranch/RanchPatrolCountdown.vue`：牧场巡查倒计时组件（新增）。

---

## 2. 已完成的提交（按时间）

| 提交 | 内容 |
| --- | --- |
| `ed0f086` | 以薯换福 11-28 分享标识适配；独立护主犬跨日缓存；宠物自动切换（护主犬礼包用完切比熊）；补齐红薯 Plant 数据 |
| `3c7e3ef` | 修复「自动捣乱指定好友 GID」保存后被配置归一化清空 |
| `0c5dfb4` | 修复牧场每日福利在夜间不可领时被误标「今日完成」，改为稍后重试；日常阶段跨日重置 |
| `8d499ea` | 连接协议 1.17.1.13；以薯换福 1034184 改为「本账号被限」，不再删除共享标识；比价缓存按账号/日期隔离 |
| `a752dd7` | 凌晨捣乱独立调度：00:30–07:30、只对护主犬好友、先务农再捣乱、额度/窗口停止；牧场倒计时迁到牧场主页 |
| `ec813d3` | 协议 1.17.1.14、TSDK 升级、89 版配置/种子/活动植物/图标、口令码后端接口、好友偷菜 `is_all=false` |
| 本次待提交 | 牧场巡查倒计时改为概览「待处理」卡片独立状态行 + 我的牧场标题旁紧凑显示；本交接文档 |

---

## 3. 各模块关键行为与不变量

### 3.1 以薯换福（`core/src/services/activity-center/yishuhuanfu.ts`）

- 活动组 `2026111707`，主活动 `2026111708`，期间 2026-11-25 ~ 2026-12-09。
- 命令走 `ActivityService.Operate` 的 `cmd`，参数/回包在 `100+cmd` 槽位（91→191 等）。
- 分享标识：
  - `cmd 98` 回包 5 号位 `shop_ref` 才是 `{activity_id,gid,share_key}`；2 号位是 32 位邀请码，不要混用。
  - 卖好友（cmd 93）必须带 `params.shop`，否则不成交；cmd 92 查好友同样要带。
  - 标识存档在 `core/src/models/store/yishu-share-keys.ts`，按 gid 一文件、跨日失效。
- **1034184 语义**：不是链接失效，是发起查询的账号被风控限流。处理原则：
  - **绝不删除共享标识存档**；
  - 抛 `YSHF_SHOP_LOOKUP_BLOCKED`；
  - 一轮连续 3 家被拒即中止本账号本轮扫描。
- 兑换目录 `cmd 97` 的 6 号位是累计已兑换次数；剩余 = `limit - exchanged`。
- 物品 ID 与上游一致使用 `1032`（蜜薯），不要改成 `40307`（那是红薯作物收获物）；本地活动图标 `ACTIVITY_ITEM_IMAGE_PATHS` 里 `1032` → `sweet-potato.svg` 保留。

### 3.2 好友宠物缓存与护主犬

- `core/src/services/friend/pet-cache.ts`：当天宠物结论（protect/other/unknown），跨日失效。
- `core/src/services/friend/protect-dog-cache.ts`：只存「已验证有护主犬」的好友，**跨日保留**；每日同步直接跳过这些好友，其余好友重新确认。
- 进入好友农场时 `enterFriendFarm` 会自动刷新宠物缓存：偷菜、帮忙、捣乱、天气扫描都会顺手更新，零额外 RPC。
- 宠物自动切换（`core/src/services/pet-dog-switch.ts`）：
  - 设置项 `pet_guard_dog_auto_switch`（默认 false）；
  - 护主犬「同气连枝」每日次数用完 → 切比熊上场；次数恢复 → 切回护主犬；
  - 依赖 `GetDogInfo` 的 `skill_usages`（skill 2001 / dog 90021）。

### 3.3 凌晨捣乱（`core/src/services/friend/bad-night*.ts`）

- 设置项仍是 `friend_bad`（默认 true），但已从普通好友巡查彻底拆出。
- 时间窗口：**00:30–07:30**（系统配置时区）。
- 规则：
  1. 每轮进入好友农场后，用本次 `Enter` 回包判断当前上场的狗；
  2. **只有当前上场护主犬的好友才继续**，没有护主犬/其他狗直接跳过，不务农也不捣乱；
  3. 有护主犬的好友：先按需务农（一键 Farming），再在额度内放草/放虫；
  4. 自己放过的草/虫地不再尝试务农；对方清掉后自动恢复该地的帮忙/再放资格；
  5. 有进展 1 分钟后复查；没有候选好友时 5 分钟；
  6. 额度用完立即停止；到 07:30 窗口结束也停止；次日 00:30 恢复；
  7. 历史护主犬好友优先访问；单轮最多 20 位好友、30 次捣乱；
  8. 与好友巡查互斥：好友巡查在跑时本轮让路。
- 相关设置 UI 文案已更新；没有新增独立设置项。

### 3.4 牧场

- 每日福利（`ranch/daily.ts`）：只有领取成功或确认已领取才标记 `doneToday`；不可领时 10 分钟后重试，避免夜间检查一次就整天不领。
- 日常阶段 `tasks/share/benefit` 在跨日时清除完成标记。
- 牧场巡查倒计时：原来在仪表盘，已移到牧场主页；目前显示在：
  - 牧场概览「待处理」卡片顶部（独立状态行）；
  - 我的牧场「动物详情」标题旁（紧凑模式）。
  - 复用 `RanchPatrolCountdown.vue`。

### 3.5 连接协议与 TSDK

- 当前版本：QQ/微信 `1.17.1.14_20261117`。
- TSDK：
  - QQ `v3.9.0.1796042371`，`tsdk.wasm` 161084 B，SHA-256 `01a47de9…`；
  - 微信 `v3.9.0.1796041765`，`tsdk-wx.wasm` 160875 B，SHA-256 `a7bedecd…`。
- **版本号与 WASM 必须成对换**，只换一个会导致 ACE 初始化失败。
- 心跳判死阈值已放宽到连续 5 次（`core/src/utils/keepalive-policy.ts`）。

### 3.6 89 版静态配置

- 已同步 `Plant.json`、`ItemInfo.json`、`Illustrated.json`、`BuffCfg.json`、`ranch/MCItemInfo.json`。
- 新增 `EventPlants.json`、`InvalidPlants.json`、`MutantGroupSource.json`、`plant_images/manifest.json`、`milk-tea-phase-sources.json`。
- `gameConfig.ts` 已同步上游加载能力：活动植物合并、无效植物过滤、变异来源/概率、种子变异效果、阶段贴图回退。
- 阶段贴图实际图片未随上游仓库分发，manifest 存在但图片缺失时会回退到种子图；日志会显示「0 种，1485 张贴图未随仓库分发已跳过」。
- 活动植物示例：月下美人、山丹丹、金币果、经验蘑菇、狗尾草、芦苇、泡泡棉花糖、比熊棉花糖、小红花、星语铃花、森野系列等。
- 无效植物：白萝卜 `2020002` / 种子 `29999` 已过滤。

### 3.7 口令码兑换

- 后端已移植，**未加前端界面**：
  - `POST /api/giftcode/redeem`，body `{ code, accountIds? }`；
  - 服务 `core/src/services/giftcode.ts`，协议 `core/src/proto/giftcode.proto`；
  - worker 方法 `redeemGiftCode`，data-provider 已接线；
  - 批量多账号串行兑换，号间隔 400ms，最多 20 个账号；
  - 错误码 `1048002` → 礼包码无效或不存在。
- 前端「设置 → 口令码兑换」卡片未移植（用户要求不改界面）。

### 3.8 好友偷菜

- `stealHarvest` 已改为 `is_all=false`，只偷 `land_ids` 列出的地块。
- 自家收获路径 `farm/api.ts harvest` 仍为 `is_all=true`，不要一起改。
- 回归测试：`core/tests/friend-steal-is-all.test.js`。

---

## 4. 构建与测试

环境：Windows，pnpm workspace。

```powershell
cd E:\程序开发\gpt\qqfarm-claude\chenanmo
pnpm install --prod=false
```

后端：

```powershell
pnpm -C core build:ts
```

```powershell
cd core; node --test tests/*.test.js
```

前端：

```powershell
pnpm -C web build
```

```powershell
cd web; ./node_modules/.bin/vue-tsc -b
```

### 已知测试基线

全量核心测试目前 **333 通过 / 12 失败**。12 个失败均为历史基线，与本次功能无关，主要集中在：

- 公益小红花 proto 抓包断言；
- 邮箱每日时刻；
- 施肥跳过；
- 晶体变异 effect_name；
- 土地 21 升级条件（2 项）；
- 商城限购/结算；
- 网络会话稳定性（2 项）；
- 玩家场景登录（3 项）。

改动后至少跑触碰文件的 `node --check`/`tsc`/定向 `node --test`；前端至少跑 `vue-tsc` 和 `vite build`。

---

## 5. 与上游同步的方法

参考仓库：`E:\程序开发\gpt\qqfarm-claude\muyue-li`（`origin/main`）。

```powershell
cd E:\程序开发\gpt\qqfarm-claude\muyue-li
git fetch --depth 30 origin
git checkout -B main origin/main
```

常用对比：

```powershell
# proto 差异
diff -rq ..\chenanmo\core\src\proto core\src\proto

# 游戏配置差异
diff -rq ..\chenanmo\core\src\gameConfig core\src\gameConfig

# 服务差异
diff -rq ..\chenanmo\core\src\services core\src\services
```

注意：

- `activitypb.proto` 语义目前与上游一致（只有注释/字段顺序差异）；真正的新协议是 `giftcode.proto`。
- 配置 JSON 很大，优先整文件覆盖；但 `gameConfig.ts` 需要保留本项目的 `ACTIVITY_ITEM_IMAGE_PATHS`。
- 上游有大量设置页重构、邮箱推送、图鉴自动领取、账号保活、QQ Bot 推送等新功能，**默认不移植**，除非用户明确要求。
- 上游 `dist/` 构建产物不要直接合并。

---

## 6. 未完成 / 可选的下一步

1. **口令码兑换前端**：如需可用，需要把上游 `GiftCodeRedeemCard.vue` 适配到本项目设置页（用户此前要求不改界面，需确认）。
2. **活动自动任务**：上游还有以薯换福自动领种/分享/卖薯/提成、牧歌自动、节气自动等；目前均未移植。
3. **设置页重构**：上游把系统设置/自动控制改成目录 + 单列卡片；未移植。
4. **阶段贴图**：manifest 已同步，但实际图片未随仓库分发；如需作物生长阶段图，需要补图片或依赖回退。
5. **真实联调**：新 TSDK/1.17.1.14、口令码成功回包结构、凌晨捣乱在真实好友农场的表现（护主犬识别、务农后再捣乱）都需要测试账号验证。
6. **部署**：前端 `web/dist` 未提交；部署环境需要重新构建并刷新，才能看到牧场倒计时新位置。

---

## 7. 常用排查入口

- 活动中心快照：`core/src/services/activity-center.ts` 的 `getActivityCenterSnapshot`。
- worker API 分发：`core/src/core/worker.ts` 的 `handleApiCall`。
- 主进程 API 桥：`core/src/runtime/data-provider.ts`。
- 管理端路由挂载：`core/src/controllers/admin/index.ts`。
- 好友开关：`friend`（总）、`friend_help`、`friend_steal`、`friend_bad`（凌晨捣乱）。
- 牧场开关：`ranch_*`，间隔 `ranch_check_minutes` / `ranch_check_min_seconds` / `ranch_check_max_seconds`。
- 宠物切换开关：`pet_guard_dog_auto_switch`。
