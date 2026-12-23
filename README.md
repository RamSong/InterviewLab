<div align="center">

# InterviewLab Manager · 定制版

**为 InterviewLab 项目定制的测试服务器部署管理器 —— 开机自启，收到 Action 推送就自动部署**

![Go](https://img.shields.io/badge/Go-1.26%2B-00ADD8?style=flat-square)
![Linux](https://img.shields.io/badge/Linux-amd64-FCC624?style=flat-square)
![单文件](https://img.shields.io/badge/单文件-零依赖-4B5563?style=flat-square)

</div>

---

> **独立工具分支**：这个分支只放部署管理器本身，与 `main` 没有共同历史，**不参与主项目合并**。
> 需要它的时候直接 checkout 出来用，不要往 `main` 合。

这是我们为 **InterviewLab** 定制的测试服务器管理器，基于 1.0.2 源码，只改默认值并补一个开机自启单元。它只做三件事：**收构建包、切换版本、启停主项目**。

## 相比原版改了什么

| 项 | 原版 1.0.2 | 本分支 1.0.3 |
| --- | --- | --- |
| `autoDeploy` 自动部署 | 默认关 | **默认开** |
| `autoStart` 开机启动主项目 | 默认关 | **默认开** |
| `autoFill` 缺包自动补齐 | 默认关 | **默认开** |
| `persist` 保留清单 | 不含 `.env` | **显式加入 `.env`、`.env.local`** |
| 管理器开机自启 | 只有前台 `start.sh` | **新增 `deploy/interviewlab-manager.service`** |

校验与部署逻辑一行没动：`.ready` 门控、仓库 / 分支 / 清单校验、SHA256、包内路径与大小限制、原子目录切换、健康检查、失败回滚、迟到旧包不覆盖，全部原样。

## 默认会发生什么

1. 服务器开机 → systemd 拉起 Manager → `autoStart` 立刻 `pnpm start` 已部署的主项目
2. 主仓库 `main` / `dev` push → Actions 构建 → 发布 Artifact → SSH 推到 `incoming/ssh/<包名>/` → 写 `.ready`
3. Manager 每 3 秒扫描收件目录（**常驻，不需要页面打开**）→ 校验 → 入库 `builds/`
4. `autoDeploy` 发现比当前更新的受信版本 → 停旧进程 → 备份 → 原子切换 → 启动 → 健康检查 `/api/v1/health`；失败自动回滚
5. 切换时保留 `.env`、`.env.*`、SQLite、`data`、`storage`、`history`、`uploads`、`recordings` 等数据，密钥不用重填

## 三件需要知道的事

- **自动补齐只在有已登录页面开着时才轮询 GitHub**。SSH 推送入库和自动部署是常驻的；只有 SSH 推送失败、需要从 Artifact 兜底下载时才需要有人打开面板（或点一次刷新），而且会先等 `waitSeconds`（默认 120 秒）让 SSH 先到。补齐还需要在设置里配好仅覆盖本仓库的 Actions / Contents 只读 Token。
- **自动部署不会降级**：只接受同仓库、更新的受信版本（先比 RunID，再比 Attempt），迟到的旧包和冲突包都要手动处理；手动回滚只回滚程序，不回迁数据库。
- **面板是明文 HTTP**（`secureCookie: false`）。对外请走受保护映射、反代 TLS 或 SSH 隧道，不要把 3001 直接裸露公网。

## 配置

首次启动没有 `config.json` 时按默认值生成（0600）；已存在则读取，**文件里没写的键沿用新默认值**——老配置只要没显式写过这三个开关，升级后就是自动的；显式写过 `false` 的以文件为准，在面板设置里打开即可。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `autoDeploy` | `true` | 有更新的受信包就自动部署并启动 |
| `autoStart` | `true` | Manager 启动时一并启动主项目 |
| `autoFill` | `true` | 缺包时等 `waitSeconds` 后从 Artifact 下载 |
| `persist` | 含 `.env`、`.env.local` | 切换版本时保留的数据路径 |
| `branch` | `latest` | 比较受信 `main` / `dev` 的最新包 |
| `refreshSeconds` | `30` | 页面远程检查间隔 |
| `waitSeconds` | `120` | 自动补齐前等 SSH 推送的时间 |

## 安装与开机自启

```sh
mkdir -p /root/InterviewLab-Manager
cp interviewlab-manager start.sh config.example.json /root/InterviewLab-Manager/
cd /root/InterviewLab-Manager
mv config.example.json config.json && chmod 600 config.json
./start.sh -init-stdin <<< '你的访问密码'    # 也可以首次打开页面时设置

cp deploy/interviewlab-manager.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now interviewlab-manager
```

升级只替换 `interviewlab-manager` 可执行文件，保留 `config.json`、`state/`（含 `github.token`、`auth.json`、`internal.key`）、`builds/`、`logs/`、`incoming/` 和主项目目录。换密码：停掉 Manager 后执行 `./start.sh -reset-password`。

## 源码构建

Go 1.26+、纯标准库，单文件 `main.go`（前端内嵌），无数据库、无单独前端构建：

```sh
go test -buildvcs=false ./...
go vet -buildvcs=false ./...
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -buildvcs=false -trimpath -ldflags="-s -w" -o interviewlab-manager .
```

## 目录

| 路径 | 内容 |
| --- | --- |
| `main.go` / `main_test.go` | 全部逻辑与测试 |
| `config.example.json` | 配置模板（默认已开自动部署） |
| `start.sh` | 前台启动脚本 |
| `deploy/interviewlab-manager.service` | systemd 单元：开机自启、崩溃重启 |
| `ci/build-deploy.yml` | 主项目用的构建 + SSH 推送工作流 |

信任边界、Actions Secrets 名称（`SSH_HOST` / `SSH_USER` / `SSH_PASSWORD` / `SSH_PORT` / `SSH_INCOMING_DIR` / `SSH_KNOWN_HOSTS`）与包校验细节沿用原版，见 `ci/build-deploy.yml` 和源码注释。
