# Docker 三容器部署

三容器把游戏连接、面板服务和自动更新分开：

- `host`（`qqfarm-host`）：只运行 `session-host`、`gateway-worker`、协议和 TSDK，持有游戏 WebSocket 与心跳。
- `app`（`qqfarm-app`）：后端、前端、管理接口、自动化任务和账号 worker，通过 `/app/runtime/session-host.sock` 连接 host。
- `updater`（`qqfarm-updater`）：挂载 `/var/run/docker.sock`，检查并拉取镜像；自动重建 app，host 只提示用户手动确认。

## 数据目录

建议把 compose 和运行数据放在同一个目录，例如 `/opt/qq-farm`：

```text
/opt/qq-farm/
├── docker-compose.yml
├── .env              # 可选，参考 .env.docker.example
├── data/             # 挂载到 /app/core/data
├── runtime/          # 挂载到 /app/runtime
└── updater/          # 挂载到 /app/updater（更新器状态和确认请求）
```

数据格式与源码/旧 Docker 部署完全一致，不需要迁移数据库或重写配置文件：

- `data/`：`accounts.json`、`store.json`、`account-configs/`、日志、缓存、`game-config-sync/` 等
- `runtime/`：session-host 套接字、锁文件和 host 运行数据，首次启动自动生成
- `updater/`：`state.json`、`host-upgrade.request.json`、`host-upgrade.dismiss.json`

## 从宝塔 pnpm 部署迁移

1. 停止原来的 pnpm 服务，避免两个实例同时写 `core/data`。
2. 备份原数据目录（至少 `core/data`）。
3. 创建宿主机目录并复制数据：

```bash
mkdir -p /opt/qq-farm/{data,runtime,updater}
cp -a /原项目目录/core/data/. /opt/qq-farm/data/
cp /新项目目录/docker-compose.yml /opt/qq-farm/docker-compose.yml
cp /新项目目录/.env.docker.example /opt/qq-farm/.env
```

4. 不需要复制旧 `runtime/` 下的 pid、lock 和 socket 文件，新容器会自动生成。
5. 检查 `data/accounts.json`、`data/store.json` 存在且权限可读写，然后启动：

```bash
cd /opt/qq-farm
docker compose pull
docker compose up -d
docker compose ps
```

## 从旧版命名卷 Docker 迁移

旧版 `docker-compose.yml` 使用 `qq-farm-data` 和 `qq-farm-runtime` 命名卷。先停止旧服务（不要执行 `down -v`），再把卷内容复制到本地目录：

```bash
mkdir -p /opt/qq-farm/{data,runtime,updater}
docker run --rm -v qq-farm-data:/from -v /opt/qq-farm/data:/to alpine sh -c 'cp -a /from/. /to/'
docker run --rm -v qq-farm-runtime:/from -v /opt/qq-farm/runtime:/to alpine sh -c 'cp -a /from/. /to/'
cp docker-compose.yml .env.docker.example /opt/qq-farm/
cd /opt/qq-farm && cp .env.docker.example .env
docker compose up -d
```

确认新栈运行正常、账号在线后，再按需清理旧容器和旧卷。

## 配置 Docker Hub 与 GitHub Actions

### 1. 创建 Docker Hub Token

登录 [Docker Hub](https://hub.docker.com/) 后：

1. 点击右上角头像 → **Account settings** → **Personal access tokens**。
2. 点击 **New access token**。
3. 名称随意，例如 `qq-farm-actions`。
4. **Access permissions** 选择 **Read & Write**（推送镜像需要写权限）。
5. 点击生成并立即复制 Token。Token 只显示一次。
6. 确认右上角/账户信息中的 Docker Hub **用户名**（注意不是邮箱），稍后填入 `DOCKERHUB_USERNAME`。

### 2. 在 GitHub 仓库添加 Secret

打开仓库的 Actions Secrets 页面：

`https://github.com/chenanmo/qq-farm-bot/settings/secrets/actions`

点击 **New repository secret**，分别添加：

| 名称 | 值 |
| --- | --- |
| `DOCKERHUB_USERNAME` | Docker Hub 用户名，不是邮箱 |
| `DOCKERHUB_TOKEN` | 上一步生成的 Personal access token |

如果 Docker Hub 用户名不是 `chendarkdevil`，再在 **Variables** 标签添加仓库变量：

| 名称 | 值 |
| --- | --- |
| `DOCKERHUB_NAMESPACE` | 你的 Docker Hub 用户名 |

同时需要修改服务器部署目录的 `.env`，让 compose 使用对应命名空间的镜像：

```env
APP_IMAGE=你的DockerHub用户名/qqfarm-app:latest
HOST_IMAGE=你的DockerHub用户名/qqfarm-host:latest
UPDATER_IMAGE=你的DockerHub用户名/qqfarm-updater:latest
```

### 3. 触发镜像构建

- 推送到 `feat/docker-deploy` 分支后会自动触发 workflow；
- 也可以打开仓库 **Actions** → **Build and push Docker images** → **Run workflow** 手动触发（可勾选 `force_host` 强制重建 host 镜像）。

构建完成后，在 Docker Hub 账号下应能看到：

- `qqfarm-app`
- `qqfarm-host`
- `qqfarm-updater`

### 4. 安全提示

- `DOCKERHUB_TOKEN` 只配置在 GitHub Secrets 或服务器 Docker 登录配置中，不要提交到仓库或写进 compose 文件。
- 如果怀疑令牌泄露，请在 Docker Hub 的 **Personal access tokens** 中撤销并重新生成。

## 自动构建与推送镜像

`.github/workflows/docker-publish.yml` 在推送到 `feat/docker-deploy` 分支时自动执行：

- 构建并推送 `qqfarm-app:latest` 和 `sha-<短提交>`
- 构建并推送 `qqfarm-updater:latest` 和 `sha-<短提交>`
- 计算 host 源码指纹，只有协议/tsdk/会话相关文件变化时才构建并推送 `qqfarm-host:latest`

需要在 GitHub 仓库配置：

- Secret：`DOCKERHUB_USERNAME`
- Secret：`DOCKERHUB_TOKEN`
- 可选 Variable：`DOCKERHUB_NAMESPACE`（默认使用 `DOCKERHUB_USERNAME`）

镜像默认推送到：

- `chendarkdevil/qqfarm-app:latest`
- `chendarkdevil/qqfarm-host:latest`
- `chendarkdevil/qqfarm-updater:latest`

如果 Docker Hub 用户名不是 `chendarkdevil`，在 GitHub 仓库 Variables 设置 `DOCKERHUB_NAMESPACE`，并在服务器 `.env` 中修改 `APP_IMAGE`、`HOST_IMAGE`、`UPDATER_IMAGE`。

## 更新器行为

- 默认每 10 分钟拉取一次镜像（`UPDATE_CHECK_INTERVAL_MS=600000`），避免触发 Docker Hub 匿名拉取限流；已登录 Docker 或私有仓库可自行缩短。
- **app 更新**：新镜像的 IPC 版本与当前 host 兼容时，自动执行 `docker compose up -d --no-deps app`，保留上一版镜像并在健康检查失败时自动回滚；不会重启 host。
- **host 更新**：只拉取镜像并把待升级状态写入 `updater/state.json`。前端顶部出现提示，设置页「版本更新」也显示 Docker 更新卡片；用户点击「确认升级」并二次确认后，后端写入 `host-upgrade.request.json`，更新器才执行 `docker compose up -d --no-deps --force-recreate host`。
- host 升级会断开当前游戏连接，部分账号可能需要重新扫码或更新 Code；请在不影响挂机时操作。
- 「暂不升级」会按当前 host 目标指纹忽略提示；以后出现新的 host 指纹会重新提示。

## 常用配置

参考 `.env.docker.example`：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `3008` | 面板对外端口（映射到 app 的 3007） |
| `TZ` | `Asia/Shanghai` | 时区 |
| `APP_IMAGE` | `chendarkdevil/qqfarm-app:latest` | app 镜像 |
| `HOST_IMAGE` | `chendarkdevil/qqfarm-host:latest` | host 镜像 |
| `UPDATER_IMAGE` | `chendarkdevil/qqfarm-updater:latest` | 更新器镜像 |
| `UPDATE_CHECK_INTERVAL_MS` | `600000` | 更新检查间隔 |
| `AUTO_UPDATE_APP` | `true` | 是否自动更新 app |
| `HOST_STACK_DIR` | 自动识别 | 手动指定 compose 在宿主机上的绝对路径 |
| `COMPOSE_FILE` | 自动探测 | 手动指定 compose 文件名（相对挂载目录，默认依次找 `docker-compose.yml`、`docker-compose.yaml`、`compose.yml`、`compose.yaml`） |

## 安全与排查

- `updater` 需要挂载 `/var/run/docker.sock`，等价于宿主机 root 权限；只应部署在自己的可信服务器上，不要暴露到公网。
- 更新器日志：`docker logs -f qqfarm-updater`
- 更新状态文件：`/opt/qq-farm/updater/state.json`
- app 与 host 通过共享的 `/app/runtime/session-host.sock` 通信；app 重建时会自动 detach/attach 已有在线会话，正常不会断开游戏连接。
- 如果自动识别不到宿主机 compose 目录，在 `.env` 中设置 `HOST_STACK_DIR=/opt/qq-farm` 后重启 updater。
- 更新器报 `找不到 compose 文件` 时，说明挂载目录里没有它认识的文件名：先 `docker exec qqfarm-updater ls -la /app/host-stack` 看目录内容，再把 compose 改名成 `docker-compose.yml`，或在 `.env` 里设 `COMPOSE_FILE=实际文件名` 后重启 updater。
