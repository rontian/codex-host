# CodexHost Relay — NAS 部署指南

本目录用于从源码构建并运行 CodexHost Relay。本 fork 针对 NAS + VPS Nginx Stream + NPS TCP 隧道进行了部署适配，不需要预先发布 Relay 镜像。

## 1. 文件与修改说明

| 文件 | 用途 |
| --- | --- |
| `compose.yaml` | 上游基础配置，保持不变 |
| `compose.override.yaml` | NAS 部署覆盖：项目、镜像及容器名称、端口、持久化目录、构建镜像及下载源 |
| `../Dockerfile` | 两阶段构建，增加 NODE_IMAGE、APK_MIRROR、NPM_REGISTRY 参数 |
| `.env` | 本地部署参数，不提交 Git |

Docker Compose 默认自动加载同目录下的 compose.yaml 和 compose.override.yaml。显式指定 -f compose.yaml 则不会自动加载 override；需要同时指定两个文件。

要求 Docker Compose **2.24.4 或以上**，因为端口与数据卷使用 `!override` 完整替换原有列表，避免同时映射宿主机 443 和 14443。

相关修改：
- `755f40d`：宿主机端口改为 14443。
- `1870437`：将持久化数据改为 NAS bind mount。
- `ffdff46`：采用相对路径，数据与源码分离。
- `3ee3b4c`：Docker 基础镜像、Alpine APK 和 npm 下载源参数化。

## 2. 部署结构

```text
/volume1/docker/
├── codex-host/                     # Git 源码仓库
│   └── packages/remote-relay/
│       ├── Dockerfile
│       └── deploy/
│           ├── compose.yaml
│           ├── compose.override.yaml
│           ├── README.md
│           └── .env
└── codexhost-relay/
    └── data/                       # 独立持久化目录
```

当前 override：

```yaml
name: codexhost-relay
services:
  relay:
    image: codexhost-relay:local
    container_name: codexhost-relay
    build:
      args:
        NODE_IMAGE: ${RELAY_NODE_IMAGE:-node:24-alpine}
        APK_MIRROR: ${RELAY_APK_MIRROR:-https://mirrors.aliyun.com/alpine}
        NPM_REGISTRY: ${RELAY_NPM_REGISTRY:-https://registry.npmmirror.com}
    ports: !override
      - "14443:443"
    volumes: !override
      - ../../../../codexhost-relay/data:/data
```

相对路径以基础 Compose 文件所在的 deploy 目录为基准，向上四级到源码仓库的父目录。若整个部署目录迁移，保持两个目录的相对关系即可。

数据位于源码仓库及 Docker build context 之外，避免私钥进入 Git 或构建上下文。容器 /data 内保存 ACME 账户、证书、私钥和设备名称绑定（acme-account.pem、certificate-key.pem、certificate.pem、names.json 等）。这不是可随意删除的缓存。容器重建或更新应保留这些文件。

## 3. 环境变量

在 deploy 目录创建 .env。最小配置：

```dotenv
RELAY_DOMAIN=codex.rontian.top
```

完整可选配置：

```dotenv
RELAY_DOMAIN=codex.rontian.top
RELAY_NODE_IMAGE=node:24-alpine
RELAY_APK_MIRROR=https://mirrors.aliyun.com/alpine
RELAY_NPM_REGISTRY=https://registry.npmmirror.com
```

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| RELAY_DOMAIN | 是 | 无 | 基础域名，不包含 https://、relay. 前缀或端口 |
| RELAY_NODE_IMAGE | 否 | node:24-alpine | 构建及运行阶段的 Node 基础镜像 |
| RELAY_APK_MIRROR | 否 | https://mirrors.aliyun.com/alpine | Alpine APK 镜像根地址 |
| RELAY_NPM_REGISTRY | 否 | https://registry.npmmirror.com | npm ci / npm prune 使用的 registry |

原有 .env 只包含 RELAY_DOMAIN 时，无须新增任何变量即可使用国内下载源。三个新增变量仅用于镜像构建，不是 Relay 运行时配置。Dockerfile 独立构建时默认使用官方源，国内镜像默认值由 override 提供。

若想恢复官方源，可显式设置：

```dotenv
RELAY_APK_MIRROR=https://dl-cdn.alpinelinux.org/alpine
RELAY_NPM_REGISTRY=https://registry.npmjs.org
```

## 4. 首次部署

```bash
cd /volume1/docker
git clone --depth 1 --single-branch --no-tags -b main git@github.com:rontian/codex-host.git
cd codex-host/packages/remote-relay/deploy

docker compose version

mkdir -p ../../../../codexhost-relay/data
chown 1000:1000 ../../../../codexhost-relay/data
chmod 700 ../../../../codexhost-relay/data

# 仅在首次创建 .env 时执行，避免覆盖已有配置
[ -f .env ] || printf '%s\n' 'RELAY_DOMAIN=codex.rontian.top' > .env

docker compose config
docker compose up -d --build
```

若仓库已经存在，不要重复 clone，改为 git pull --ff-only。目录权限命令需要足够的宿主机权限；镜像以非 root node 用户（UID/GID 1000）运行。若之前使用命名卷，先停止服务并安全备份、迁移旧 /data 内容，再切换到 bind mount，避免丢失现有身份、证书和名称绑定。

在 docker compose config 输出中确认：
- 只有宿主机 14443 映射至容器 443/tcp。
- /data 的 source 为 /volume1/docker/codexhost-relay/data（按实际部署路径）。
- build.args 包含所需的三个构建参数。

自动加载与显式加载的等价命令：

```bash
docker compose -f compose.yaml -f compose.override.yaml up -d --build
```

## 5. 网络、DNS 与证书

完整链路：

```text
公网 TCP 443
  -> VPS Nginx Stream SNI
  -> VPS 127.0.0.1:15443（去除 PROXY Protocol）
  -> VPS NPS TCP :14443
  -> NAS NPC
  -> NAS_IP:14443
  -> Relay 容器 :443
```

NPS 使用 TCP 模式，服务端口 14443，目标为 NPC 可访问的 NAS_IP:14443。如果 NPC 直接运行在 NAS 宿主机或使用 host 网络，可按实际情况使用 127.0.0.1:14443。桥接网络容器中的 localhost 不等于 NAS 宿主机。

DNS 配置：在 rontian.top 添加 A 记录 *.codex，指向 VPS 公网 IPv4；Cloudflare 使用仅 DNS。公网只需开放 TCP 443，NPS 14443 应限制为内部访问，NAS 映射端口也应限制为可信内网。当前 override 默认绑定所有宿主机接口，依赖 NAS 防火墙进行访问限制。

Relay 控制地址为 https://relay.codex.rontian.top，设备地址为 https://<name>.codex.rontian.top。使用 Let's Encrypt TLS-ALPN-01 自动签发独立证书，不需要 DNS 服务商 API Key 或通配符证书。控制域名由 Relay 维护，设备域名由对应 CodexHost 维护。整个链路必须保持原始 TLS 透传，不能经过终止 TLS 的 HTTP 反向代理。

容器可以先构建启动，但公网 DNS/NPS/443 尚未连通时，首次证书申请可能失败。不要反复删除数据目录或更换域名来重试，以免触发 CA 限额。

参考 VPS 完整配置与重建记录：[os_nginx_stream](https://github.com/rontian/os_nginx_stream)。

## 6. 验证及更新

### 从旧 deploy 项目迁移（仅首次）

旧配置默认使用目录名 deploy 作为 Compose 项目名，可能与其他服务（例如 javboss）共用项目标签。新配置固定项目名 codexhost-relay、镜像 codexhost-relay:local、容器 codexhost-relay，默认网络为 codexhost-relay_default。不要对旧 deploy 项目执行 down 或 --remove-orphans，以免影响其他服务。

先检查旧容器身份，再仅停止并删除旧 Relay 容器：

```bash
docker inspect deploy-relay-1 --format '{{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.project"}}'
# 仅确认输出为 relay deploy 后执行：
docker stop deploy-relay-1
docker rm deploy-relay-1
```

然后按下方更新命令构建启动。无需迁移 bind mount 数据，也无需新增 .env 参数。旧镜像可暂时保留；不要清理共用网络或其他服务。

### 常规验证

```bash
docker compose ps
docker compose port relay 443
docker compose logs --tail 100 relay
ls -lah ../../../../codexhost-relay/data
```

预期宿主机映射 14443 -> 443/tcp。NPS、DNS 和证书签发完成后，从公网验证：

```bash
curl -v --connect-timeout 5 --max-time 15 https://relay.codex.rontian.top/
```

控制域名证书正常且 HTTP 返回 404 是预期行为，不代表 Relay 故障。然后在电脑 CodexHost 的连接设备设置中选择自建中转，填写基础域名 codex.rontian.top 并验证手机访问。

更新：

```bash
cd /volume1/docker/codex-host
git pull --ff-only
cd packages/remote-relay/deploy
docker compose config
docker compose up -d --build
docker compose logs --tail 100 relay
```

更新可能短暂断线，持久化目录不变。不需要例行使用 --no-cache，也不要删除数据目录或使用清理数据卷的操作作为常规排障手段。

## 7. 构建下载慢或失败

Docker registry、Alpine APK 源、npm registry 是不同的下载环节，Docker 镜像加速器不会加速 RUN apk add 或 npm ci。

| 现象 | 排查 |
| --- | --- |
| load metadata for node:24-alpine 返回 402 | Docker Registry 镜像加速服务错误；先尝试 docker pull node:24-alpine |
| 本地镜像存在但仍请求远程 metadata | BuildKit 可能仍解析远程镜像信息；检查 docker buildx ls |
| apk add --no-cache patch 很慢 | 检查 RELAY_APK_MIRROR、容器构建网络及 DNS |
| npm ci 很慢 | 检查 RELAY_NPM_REGISTRY、lockfile 中非标准下载地址和构建网络 |
| ERR_INVALID_PACKAGE_CONFIG: /app/packages/remote-relay/package.json permission denied | 运行阶段文件读取权限不足；已增加 chmod -R a+rX /app，并在 USER node 后增加可读性检查，重新构建验证 |
| /data EACCES | 检查宿主机目录、UID/GID 1000 权限和 NAS ACL |
| 443 / 14443 绑定失败 | 检查 Compose 最终配置和宿主机端口占用 |

本次 NAS 曾遇到轩辕镜像 docker.xuanyuan.me 返回 HTTP 402；随后 docker pull node:24-alpine 和 docker pull docker.1ms.run/library/node:24-alpine 均成功，并获得相同 digest。若官方镜像名继续遇到该问题，可在 .env 追加或修改：

```dotenv
RELAY_NODE_IMAGE=docker.1ms.run/library/node:24-alpine
```

然后 docker compose up -d --build，无需修改 Dockerfile 或重启 Docker。第三方镜像服务可用性会变化，使用前应确认可信度；必要时切回官方镜像。

为减少上游冲突，package-lock.json 未修改。npm registry 参数不能保证覆盖 lockfile 中所有固定的第三方下载 URL；若仍有网络错误，以具体构建日志为准。

## 8. 安全与当前验证状态

自建 Relay 默认不提供注册准入控制，知道控制地址的人可能注册使用；设备 Web 访问仍需要设备的访问令牌。不要公开登录链接、二维码、证书私钥或 /data 备份。共享 NPS/Stream 出口可能使 Relay 将多个客户端视为同一来源 IP，应关注连接频率限制和异常注册。

截至本次记录，国内源构建已成功（36.9 秒），但容器因 package.json permission denied 反复重启。已修复运行镜像 /app 的可读与目录遍历权限，保留 root 所有权及非 root node 用户，并增加构建时读取检查。已固定 Compose 项目、镜像和容器名称；修复后的镜像构建、容器启动、NPS 连通和证书签发仍需 NAS 实测。

上游说明：[自建中转](../../../docs/product/self-hosted-relay.md) · [Relay README](../README.md)。

## 9. 设备证书调试日志

在 deploy/.env 中增加或修改 `CODEXHOST_RELAY_DEBUG=1`（默认 0），然后执行 `docker compose up -d --build`。仅 restart 不会应用新的环境变量或源码。用 `docker logs -f --timestamps codexhost-relay 2>&1` 查看。重点观察 relay.listening、registration、acme.connect、acme.account、tls.route、device.route、forward 等事件。调试输出仅记录显式选择的元数据及错误类型/代码，不输出认证头、Token、私钥、请求体或任意异常消息。ACME HTTPS 内容仍为加密状态，服务端无法读取订单内部响应。完成排障后设置为 0 并执行 docker compose up -d。保留 /data 与客户端身份，不要反复绕过 CA 重试限制。
