# Gateway 请求缓存、去重丢弃与优先级插队设计草案

> 状态：设计稿 v3（已吸收两轮静态评审意见，尚未实现）。
>
> 目标：在现有单 WebSocket 网关队列上增加“同内容未完成请求丢弃”“人为操作插队/最后点击胜出”“多优先级调度”的机制，减少重复发包和网关静默断流，同时保证调用方不会卡死、场景状态不会乱序。

## 0. 评审结论与拍板项（v3 更新）

### 0.1 落地前必须完成的三个 P0 前置项

1. **入队原子性（P0-1）**
   - 请求体编码、key 计算全部在进入队列前完成；
   - `enqueue(req, key)` 内部不得出现任何 `await`，`pendingByKey.get → 判定 → delete/insert` 与 `requestQueue` 更新在同一同步临界区完成；
   - 本地模式直接复用单线程同步临界区；hosted 模式在本地上层入口同步登记 `pendingByKey`，再异步调用 `hosted.request`，确保不会出现两个同 key 请求同时通过检查的窗口。
2. **请求 key 稳定性审计（P0-2）**
   - 阶段 0 先对现有请求体做稳定性/区分度审计：同一请求连续两次入队 key 必须一致；不同意图请求 key 必须不同；
   - 推荐 key：`accountScope | serviceName | methodName | sha256(requestBytes)`，哈希用 Node `crypto.createHash` 同步计算，不引入异步窗口；
   - 若请求体包含 protobuf map 等非稳定序列化字段，先在编码前做对象级稳定排序，再编码；不稳定字段无法验证前不开启该方法的去重；
   - 写请求默认注入本地 `intentId`（每次操作/每轮自动化意图生成）作为可选 key 维度，避免“连续买两次相同商品”被误判重复；意图 ID 不参与只读快照去重。
3. **统一丢弃结算封装（P0-3）**
   - 提供统一 `RequestDroppedError`（`code: REQUEST_DUPLICATE_DROPPED | REQUEST_SUPERSEDED`，带 key/reason）及 `isRequestDropped(err)`；
   - 所有丢弃路径必须立即 settle 调用 Promise，框架级不变量：**被丢弃请求绝不允许悬挂**；
   - 被丢弃请求不得通过 `beforeSend`/`onSent`，不得计入预算 guard、`recordOperation`、自动化失败次数；
   - 调用方统一捕获 `isRequestDropped` 并按跳过处理；日志降级为 skip/debug，不报网关错误。

### 0.2 六项拍板结论（评审第五节）

| # | 问题 | 结论 |
| --- | --- | --- |
| 1 | last-wins 范围 | **默认推荐模式**：同 key/同目标可替换人为请求 last-wins；不同人为写操作按顺序执行。严格全局 last-wins 仅作为灰度开关；被取代的人为写操作至少记录 warn 日志，不静默吞掉。 |
| 2 | 在途重复 | **方案 A**：已有在途同 key 请求时，后来请求直接丢弃；写操作由 UI 侧禁用重复点击。方案 B（完成后重跑）暂不实现。 |
| 3 | 写请求去重 | **阶段 1 只读请求先开启内容去重**；写请求先做“同 key 在途单飞 + intentId/可配置开关”，不做无差别内容去重。 |
| 4 | restaurant 班次 | 设计目标优先级为 `manual > scene-barrier > farm > ranch > friend > restaurant > background`；但 `restaurant` 是否从 `background` 提升为独立业务班次先用配置开关灰度，默认保持现有 background 行为，避免改变现有调度性格后再叠加新机制。 |
| 5 | scene-barrier 实现 | 采用**显式 barrier**：场景切换请求入队时开启 barrier，阻塞普通场景读请求及 manual（scene 拥有者除外）调度；场景请求 settle（成功/失败/超时）时释放；看门狗按 `max(timeoutMs + 5000, 5000)` 计算而非写死 15s，超时强制释放并告警，避免永久卡死队列。继续复用现有 automation-lock 做任务级互斥，但网络队列层需要它自己的明确顺序保证。 |
| 6 | hosted 模式入口 | 在 **`sendMsgAsync` 统一入口**做 key 计算与 `pendingByKey` 登记/判定：本地路径交给本地 `requestQueue`，hosted 路径在调用 `hosted.request` 前同步登记为 `inflight`，在其 resolve/reject 回调中释放；本地与 hosted 共用同一份每 worker 的 `pendingByKey` 表，避免两套去重表不一致。 |

### 0.3 二次复审拍板（v3）

1. **看门狗阈值不再写死 15s**：按当前 scene-barrier 拥有者请求的实际 `timeoutMs` 计算：`watchdogMs = max(sceneRequest.timeoutMs + 5000, 5000)`（默认场景请求 20s 时约 25s）；配置项只能增大不能小于 `timeoutMs + buffer`。原则：看门狗必须晚于场景请求自身超时，确保正常超时/失败路径先 settle，超时后仍能兜底强制释放。
2. **增加 tombstone / 中间态**：除 `pendingByKey`（当前活跃条目）外，维护 `tombstonesByKey`（已从队列移除但 Promise 尚未 settle 的旧条目，状态 `superseding`/`dropping`）。被取代请求先从队列移除并进入 tombstone、立即 reject Promise；旧 key 在 Promise `.finally`/settle 后才从 tombstones 删除。窗口期内若同 key 没有活跃条目但存在 tombstone，新请求按 duplicate 丢弃、不直接插入；替换新请求本身则放在同一次同步临界区内原子插入，替换前先完成旧条目 tombstone 转移，避免同 key 抖动。
3. **scene-barrier 期间 manual 默认等待**：barrier 激活且拥有者场景请求在途时，manual（除它本身是 scene-barrier 拥有者外）也不得穿越 barrier，必须排在场景切换完成后执行；critical 心跳/ACE 仍独立发送。场景切换是强一致边界，不能被人为请求打断。
4. **barrier 释放条件明确为“场景请求 settle（含失败/超时）”**，不等待服务端场景状态二次确认；失败后立即放行普通读请求属于刻意取舍，调用方依靠 `refreshRequired`/刷新核对兜底。
5. **`intentId` 与 `replaceGroup` 正交**：`intentId` 属于写入语义（区分两次合法写操作，防止误丢）；`replaceGroup` 属于展示语义（同一次用户意图的多次刷新/同目标查看防冗余）。二者可组合但用途不同；last-wins 默认只按 key 判定，`replaceGroup` 仅在推荐模式的同目标可替换分支生效。

### 0.4 阶段 0（前置验证）

在实现阶段 1 前完成：

- key 稳定性审计脚本/测试用例：覆盖只读快照、带 map 字段请求、写请求；
- 入队原子性单元测试：同 tick 并发同 key/不同 key/人为插队；
- 丢弃结算契约测试：确认所有入口收到 drop 错误后不悬挂、不记预算/不写失败日志；
- manual / scene-barrier / hosted 登记的调度约束交互矩阵测试。

## 1. 背景与现有基础

当前请求链路已经具备：

- 单条 WebSocket 网关，所有业务共享 `requestQueue`、`pendingCallbacks`、`client_seq`；
- 请求班次（`core/src/utils/request-priority.ts`）：
  `critical > foreground > farm > ranch > friend > background`
- 业务总在途上限 3，非前台业务（farm/ranch/friend）合计最多 1；
- 各显式班次独立在途/排队配额；
- 所有非 critical 业务请求共享 200ms 最小发送间隔；
- 网关无回包时农场/好友/牧场请求统一退避，background 请求让路；
- 请求班次通过 `AsyncLocalStorage` 注入（`core/src/utils/request-context.ts`）。

本设计在此基础上增加：

1. 未完成请求集合（按请求内容去重）；
2. 重复请求**直接丢弃**（不是合并、不是复用前一个 Promise）；
3. 人为请求高优先级插队与“最后一个人为请求胜出”；
4. 分层优先级与可配置策略。

## 2. 核心规则

### 2.1 请求内容缓存集合

维护一个未完成请求表（Pending Request Set）：

- 键（key）：`account/worker 作用域 + serviceName + methodName + canonical(body)` 的稳定哈希；
- 值：对应队列项/在途项、优先级、请求键、创建时间、来源等；
- 生命周期：请求入队时登记，**在请求完成、失败、超时、被取消或被丢弃时移除**；
- 范围：包括“队列中排队”的请求和“在途已发送”的请求（同 key 都算未完成）；
- 临界区：`pendingByKey` 与 `requestQueue` 的增删改必须在同一个同步代码段内完成，禁止 `await` 夹在判定与写入之间。

同一 key 已存在时：

- 后来请求优先级 **低于或等于** 已有请求：**丢弃后来请求**，不发起 RPC；
- 后来请求优先级 **高于** 已有请求，且已有请求仍在队列中、尚未发送：**删除已有请求（旧请求标记为被取代）**，插入新请求；
- 已有请求已在途发送：无法撤回，按方案 A 处理——丢弃后来请求。

### 2.2 丢弃不是合并

本设计明确采用“丢弃”语义：

- 被丢弃的请求不会挂到前一个请求上，也不会复用前一个请求的响应；
- 被丢弃请求的调用 Promise 必须立刻结算，不能一直挂起：
  - 统一抛出 `RequestDroppedError`（`REQUEST_DUPLICATE_DROPPED` / `REQUEST_SUPERSEDED`）；
  - 或由统一封装返回跳过结果，但同一个项目内必须二选一并统一；
- 自动任务收到“被丢弃/被取代”后按“本轮跳过”处理，等下一轮自然重试；
- 面板轮询静默忽略；人为点击被后来的点击取代时，按策略静默或轻提示并记 warn。

### 2.3 人为请求规则

人为请求（来自面板点击、HTTP 操作等 foreground 上下文）优先级最高：

1. 可以插队到所有普通业务请求之前；
2. 如果缓存集合里已有同内容请求：
   - 若旧请求还在队列中：删除旧请求（旧调用方收到 superseded），立即执行人为请求；
   - 若旧请求已在途：按方案 A，丢弃后来的人为请求；
3. 队列繁忙时如果出现多个人为请求：
   - **默认推荐模式**：相同 key、同页面刷新、同目标可替换请求只保留最后一个；
   - 不同人为写操作按顺序执行，避免“先点补货再点清理”丢失补货；
   - **严格全局模式**（可配置）：“任意多个人为请求只留最后一个，其他人为请求丢弃”；
4. 被取代的人为请求必须记录 warn 日志（操作内容、等待时长、被谁取代），便于排查“点了没生效”。

### 2.4 队列中 vs 在途

必须区分两个阶段：

- **队列中（queued）**：请求尚未加密/尚未写入 socket，可以从 `requestQueue` 删除、从集合移除，调用方立即收到 superseded/dropped；
- **在途（in-flight / pending）**：请求已分配 `client_seq` 并写入 socket，无法撤回；
  - 同一 key 被丢弃的规则：在途重复请求采用方案 A，直接丢弃后来请求；
  - 不应尝试“取消请求并重发”，否则会破坏服务端请求顺序和场景操作；
  - 若后续实现支持取消，只能在 `beforeSend` 尚未通过、尚未进入写入链时取消。

## 3. 优先级分层建议

保留现有 `critical` 独立通道，并在业务班次上补充/细化：

| 优先级 | 名称 | 典型请求 | 是否参与内容去重 | 备注 |
| --- | --- | --- | --- | --- |
| P0 | `critical` | Heartbeat、ACE AntiData | 否 | 独立保留槽位，永不丢弃 |
| P1 | `manual` | 面板点击、手动操作、手动刷新 | 是 | 可插队；同 key 覆盖队列旧项；多个人为请求按策略 last-wins |
| P1.5 | `scene-barrier` | 进入/离开好友场景、`PlayerSceneLogin`、恢复场景 | 否 | 必须按顺序 + 显式 barrier |
| P2 | `farm` | 自家农场定时任务 | 是 | 除 manual/scene 外最高自动任务 |
| P3 | `ranch` | 牧场自动化巡查 | 是 | 低于 farm |
| P4 | `friend` | 好友农场巡查 | 是 | 低于 ranch |
| P5 | `restaurant` | 餐厅自动化长轮次 | 是 | 先灰度开关，默认暂保持 background |
| P6 | `background` | 宠物同步、商店补查、活动补数据 | 是 | 最低，仅空闲发送 |

### 3.1 调度约束交互矩阵（补齐评审 P1-1）

| 约束 | manual 插队后的行为 | 被丢弃队列项是否释放配额 | 说明 |
| --- | --- | --- | --- |
| 200ms 最小发送间隔 | **仍受约束**；“立即执行”指插到队首，等待上一条业务请求满足 200ms 间隔后发送 | 不涉及配额，但旧请求不得消耗发送时间戳 | 心跳/ACE critical 不受 200ms 限制；manual 不能绕过服务端突发保护 |
| 业务总在途上限 3 | manual 占用业务在途预算；有前台/manual 在途时，新后台业务请求仍按现有规则让路 | 释放旧队列项占用，不产生在途占用 | 与现有 foreground 共享逻辑一致 |
| 非前台业务合计上限 1 | manual 不计入非前台限制，可插队到 farm/ranch/friend 前 | 被删除的后台队列项立即从队列配额和 pending 表移除 | farm/ranch/friend 只能等 manual 之后发送 |
| 每班次在途/排队配额 | manual 使用自己的独立配额；删除旧项释放旧班次排队配额 | 是 | 被取代/丢弃项不得继续占用配额 |
| 低优先等待超时提升（4s） | 等待时间按入队时刻计算；已被丢弃项不参与提升；manual 始终优先于仍等待的后台项 | — | 仍保留提升，避免长期饿死；manual 不剥夺已超阈值项的提升机会，避免 starvation 死锁 |
| background 仅空闲发送 | manual 可打断/抢占 background 排队调度；在途 background 请求不能撤回，等其结束后发 manual | 是 | manual 发送后 background 需重新满足空闲条件 |
| scene-barrier vs manual | **barrier 激活期间 manual 默认等待**，不得穿越场景切换边界（触发该场景切换的 manual 本身作为 barrier owner 除外）；barrier settle 释放后 manual 仍优先于普通业务 | 是（被取代/丢弃项释放旧配额） | critical 心跳/ACE 不受影响；scene-barrier 是强一致边界 |

### 3.2 调度原则

- 同优先级内 FIFO；
- manual 插队但受 200ms 业务节流约束；
- 保留 starvation 提升（记录等待时间，超过阈值后允许穿插）；
- critical 不进入普通缓存集合；scene-barrier 需要专用顺序约束，不能因为去重或插队破坏场景切换顺序。

## 4. 数据结构草案

```ts
type RequestClass =
  | 'critical'
  | 'manual'
  | 'scene-barrier'
  | 'farm'
  | 'ranch'
  | 'friend'
  | 'restaurant'
  | 'background';

interface CachedRequestEntry {
  key: string;                 // account|service|method|sha256(body) [+ intentId]
  priority: RequestClass;
  state: 'queued' | 'inflight';
  enqueuedAt: number;
  request: QueuedRequest;
  replaceGroup?: string;       // 展示语义：仅人为可替换请求分组；与写语义 intentId 正交
  cancellable: boolean;        // 自动后台任务通常允许被 drop/supersede
  drop: (reason: 'duplicate' | 'superseded') => void;
}

interface RequestTombstone {
  key: string;
  state: 'superseding' | 'dropping';
  entry: CachedRequestEntry;
}

/** 每个 worker/account 作用域一份；两者必须在同一同步临界区更新 */
const pendingByKey = new Map<string, CachedRequestEntry>();
const tombstonesByKey = new Map<string, Set<RequestTombstone>>();
```

关键操作（全部同步临界区，无 await）：

```text
normalizeAndHash(req) // 在 enqueue 调用之前完成，可包含 protobuf 稳定排序
key = accountScope + '|' + serviceName + '|' + methodName + '|' + sha256(bodyBytes)
  [+ '|intent:' + intentId 当请求声明按意图区分]

enqueue(req, key):
  if req.class == critical:
    enqueue directly with critical lane reservation
  if req.class == scene-barrier:
    mark scene barrier active (with owner token)
    enqueue_without_dedup(req, barrierToken)
  existing = pendingByKey.get(key)

  if existing:
    if existing.state == 'inflight':
      return drop(req, 'duplicate')       // 在途不可撤回，方案 A
    if priority(req) > priority(existing):
      remove_from_queue(existing)         // existing 尚未发送
      add_tombstone(existing, 'superseding') // 旧条目进入 tombstone，Promise finally 时移除
      existing.drop('superseded')         // 立即 reject
      return insert(req, key)             // 同步临界区内原子插入新活跃条目
    return drop(req, 'duplicate')

  if tombstonesByKey.has(key):
    return drop(req, 'duplicate')         // 仅剩 tombstone 窗口：不插入，等旧 Promise settle

  if req.class == manual:
    if strictGlobalManualMode:
      dropAllOtherQueuedManual(req)
    else:
      dropQueuedManualInReplaceGroup(req)
  insert(req, key)

insert(req, key):
  insert into requestQueue by priority + FIFO (manual front)
  pendingByKey.set(key, entry)

onSettled(req, key):
  // 活跃条目 settle：仅删除仍属于该请求的 key
  if pendingByKey.get(key)?.request === req: pendingByKey.delete(key)
  // tombstone settle：从 tombstones 移除；若既无活跃条目也无 tombstone，key 才算完全释放
  remove_tombstone(req, key)
  if req.class == scene-barrier: release scene barrier (if owner token matches)
  // add_tombstone 的 releaseKey() 必须挂在调用 Promise 的 finally：
  // 保证 tombstone 清理严格对齐旧 Promise settle，而不是 reject 调用瞬间
```

## 5. 丢弃结果契约与统一封装

```ts
class RequestDroppedError extends Error {
  code: 'REQUEST_DUPLICATE_DROPPED' | 'REQUEST_SUPERSEDED';
  key: string;
  reason: string;
  dropped = true;
}
function isRequestDropped(err: unknown): boolean;
```

统一不变量：

- 任何被丢弃路径都必须调用统一 `settleDropped(req, reason)`，Promise 立即 reject `RequestDroppedError`；
- 丢弃发生在 `sendMsg` / `beforeSend` / `onSent` 之前，因此不写 `pendingCallbacks`、不占 `client_seq`、不触发预算 guard、不计 `recordOperation`；
- 调用方统一处理：
  - `checkAndClaimTasks` / 农场/牧场/餐厅/好友自动化：`isRequestDropped` 视为跳过，不增加失败次数，日志降为 skip/debug；
  - 前台轮询：静默处理；
  - 人为点击被取代：提示或忽略，但记 warn；
  - 写操作：UI 层仍保留按钮防抖/禁用重复点击，丢弃不得误扣预算或误记成功。

## 6. 关键边界与风险

### 6.1 只读 vs 写入

- **只读/快照请求**：阶段 1 启用内容去重；
- **写入请求**：
  - 同一请求还在队列/在途时丢弃后来的，通常可以防止重复点击；
  - 合法重复（同一秒连续买同一商品两次）请求体可能完全相同；写请求使用 `intentId` 或显式禁用内容去重，避免误丢；
  - 分阶段：阶段 1 只读先上，写请求只做“同 key 在途单飞 + 可配置开关”。

### 6.2 guard / beforeSend / 预算上下文

- 每个请求有独立 `beforeSend`、`expectedErrorCodes`、`timeoutMs`、预算 guard、automation round；
- 被丢弃请求不进入 `sendMsg`，因此不触发 `beforeSend`/`onSent`；不要向上层误报为已发送；
- 被取代的旧请求若已拥有预留/待核对记录，调用层需要按 skipped 处理，避免预算账本误记；
- 本设计不共享 Promise/结果，天然避免跨 context 共享响应的问题；但仍禁止跨 account/worker 共用 `pendingByKey`。

### 6.3 在途重复与人为请求

- **方案 A（默认）**：已有在途同 key 请求时，后来的人为请求也直接丢弃；
- 方案 B（暂不实现）：人为请求排到在途请求完成后立即重跑一次；
- 写操作在 UI 层禁重复点击。

### 6.4 场景屏障（scene-barrier）显式设计（评审 P1-2）

- 进入/离开好友餐厅/牧场、`PlayerSceneLogin`、恢复场景等请求进入 `scene-barrier` 队列项；
- 场景请求入队时设置 `activeSceneBarrier`（带 owner token，包含场景 action 类型/目标账号）；
- barrier 存在期间，普通场景读取/写请求**不得调度**（暂停 queue 泵只对场景屏障之外的业务请求）；critical 心跳/ACE 仍可发送；
- 场景请求成功、失败、超时或被取消时释放 barrier（仅 owner token 匹配时释放，避免旧请求误释放新屏障）；
- **看门狗**：阈值与当前 barrier 拥有者请求的实际 `timeoutMs` 挂钩：`watchdogMs = max(timeoutMs + 5000, 5000)`（默认 `timeoutMs=20000` 时约 25s）；配置只能增大，不得小于 `timeoutMs + buffer`。若场景请求在自身超时/失败路径 settle 前仍未释放，则看门狗强制释放 barrier 并记录 warn/错误，防止队列永久卡死；
- **释放条件**：barrier 释放条件 = 场景请求 settle（成功、失败、超时、取消或看门狗强制释放），**不等待**服务端场景状态二次稳定确认；失败后立即放行普通读请求是刻意取舍，由调用层 `refreshRequired`/刷新核对兜底；
- **scene-barrier 与 manual**：barrier 激活期间 manual 默认等待、不得穿越 barrier（发起此次场景切换的 manual 作为 barrier owner 除外）；barrier settle 后 manual 立即优先于普通业务；
- 不参与普通内容去重；同一目标场景重复 `PlayerSceneLogin` 可视为重复丢弃，但不同目标场景（1/2/3 切换）必须按顺序执行；
- 继续复用 `automation-lock` 做任务级互斥，但网络队列层的 scene-barrier 独立负责请求顺序。

### 6.5 hosted 模式（评审 P1-3）

- 统一入口在 `sendMsgAsync` / 本地请求调度器上层：
  1. 同步计算 key，查 `pendingByKey`（与本地模式共用同一个每 worker Map）；
  2. 若重复/被取代：按规则 drop / 替换，settle Promise；
  3. 若为本地模式：进入 `requestQueue`，发送时状态置 `inflight`，settle 时删除 key；
  4. 若为 hosted 模式：调用 `hosted.request(...)` 前先登记 `state: 'inflight'`；在 resolve/reject 回调中删除 key 并释放 barrier；
- 确认：本地与 hosted 使用**同一份 pendingByKey**，不各维护一套；hosted 模式下 `inflight` 的登记/释放钩子由统一入口负责，不依赖 hosted 内部队列结构；
- key 规范化在进入 `sendMsgAsync` 前完成，保证两条路径判定一致。

### 6.6 请求 key 规范化（评审 P0-2）

- key 组成：`account/worker | serviceName | methodName | canonical(bodyBytes) [| intentId]`；
- 优先使用同步 `crypto.createHash('sha256').update(Buffer.concat(...)).digest('hex')` 计算；
- protobuf map 字段若序列化顺序不稳定：在编码前对解码对象做稳定排序再 encode；无法保证稳定的方法先不开去重，列入审计清单；
- 登录/会话类请求、带随机数/时间戳请求、场景切换请求按策略排除或纳入 barrier；
- 写请求 `intentId` 建议从阶段 1 就设计好生成/清理生命周期，而不是阶段 3 才补。
- **`intentId` vs `replaceGroup` 定位**：
  - `intentId`：写入语义，标识“一次用户/自动化操作意图”，用于区分连续两次合法相同写操作，防止误丢；
  - `replaceGroup`：展示语义，标识“同一次用户意图的多次刷新/同目标查看”，仅用于推荐模式的可替换 last-wins 分组；
  - 二者正交，可同时存在但不可混用；last-wins 默认只按内容 key 判定，`replaceGroup` 仅决定推荐模式下同目标可替换请求的相互替换。

## 7. 日志与观测建议

增加节流日志/指标：

- `duplicate_dropped`：来源 class、service/method、key 前缀；
- `superseded`：旧 class、旧请求等待时长、新 class、被人为取代的操作详情（warn）；
- `scene_barrier_timeout`：场景屏障看门狗触发（error/warn）；
- 队列长度、在途数量、因去重减少的发包数；
- 区分“网络失败”和“缓存丢弃”，避免监控误报网关错误。

## 8. 测试清单

1. key 稳定性审计：同一请求连续入队 key 一致；不同意图/不同 map 顺序 key 行为符合预期；
2. 入队原子性：同一 tick 并发同 key 请求只保留一个；异步编码不进入临界区；
3. 同内容只读请求连续入队：第二个被丢弃，第一个正常完成并只发 1 次；被丢弃 Promise 立即 settle；
4. 同内容请求在途时再来：第二个被丢弃，不增加 `client_seq`；
5. 人为请求与队列中自动任务请求同 key：旧自动请求被移除并结算为 superseded，人为请求最先发送；
6. 多个人为请求 busy 场景：默认推荐模式与严格模式分别验证；
7. 不同服务/不同 body 不误判重复；
8. 请求完成/失败/超时/被丢弃后 key 正确释放，后续相同请求可以再次发送；
9. critical 心跳/ACE 不受去重与人为插队影响；
10. scene barrier：屏障期间普通请求及 manual 不调度（owner 除外），成功/失败/超时/看门狗超时后释放，旧 owner 不误释放新屏障；看门狗阈值随场景请求 timeoutMs 变化；
11. tombstone：被取代请求从队列移除后、Promise settle 前，若同 key 无活跃条目则新请求被丢弃；旧 Promise settle 后 tombstone cleanup 正确，不误删新活跃条目；
12. 写请求 intentId 单飞与防误丢测试；intentId 与 replaceGroup 组合边界；
13. 本地模式与 hosted 模式共享 pendingByKey、行为一致；
14. 丢弃请求不触发 guard/beforeSend/onSent/recordOperation/失败日志；
15. 压力测试：大量重复快照请求、人为插队、场景屏障期间手动等待、后台饥饿阈值。

## 9. 待决策项（评审第 9 节对应结果）

1. **last-wins 范围**：默认推荐模式（同 key/同目标可替换才 last-wins，不同写操作顺序执行），严格全局模式仅作灰度开关。
2. **在途重复**：默认方案 A（后来请求直接丢弃），写操作 UI 层禁重复点击。
3. **写请求去重范围**：阶段 1 只读先上 + 写请求 intentId 单飞/可配置。
4. **restaurant 班次**：目标层级 `P5 restaurant`，默认保持 background，配置开关灰度提升。
5. **scene-barrier**：显式 barrier + 与场景请求 `timeoutMs` 挂钩的看门狗（`max(timeoutMs+5000, 5000)`）强制释放；barrier 期间 manual 默认等待（owner 除外）；释放条件为 settle 含失败；复用 automation-lock 仅做任务互斥。
6. **hosted 模式**：统一在 `sendMsgAsync` 上层拦截，本地与 hosted 共享同一份每 worker `pendingByKey`。

## 10. 建议落地顺序（含阶段 0）

- **阶段 0**：P0 前置验证——key 稳定性审计、入队原子性、丢弃结算统一封装、调度约束交互测试；
- **阶段 1**：只读请求的未完成表去重丢弃 + 统一丢弃结果 + key 生命周期释放；
- **阶段 2**：`manual` 插队与同 key 覆盖 + 多人为请求 last-wins（默认推荐模式，严格模式灰度）；
- **阶段 3**：scene-barrier 显式屏障 + hosted 模式统一 + 写请求 intentId 单飞 + 监控指标与压力测试；
- 每阶段保留配置开关，便于线上灰度与回滚。
