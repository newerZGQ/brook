---
title: 本地运行
source: docs/README-FULL.md#local-run-testing
---

# 本地运行

直接在本机从已构建的 workspace 运行：

```sh
bash deploy/local/run.sh start       # 构建、后台启动、等待健康检查
bash deploy/local/run.sh status      # 进程、URL、应用数据、健康状态
bash deploy/local/run.sh logs        # 跟踪日志
bash deploy/local/run.sh restart     # 停止、重建、重新启动
bash deploy/local/run.sh stop        # 停止（数据保留）
bash deploy/local/run.sh test        # 运行 pnpm verify（构建 + 全部测试）

# 按端口发现监听进程的健壮重启
bash deploy/local/restart.sh         # 先构建，再停止、启动、校验健康
bash deploy/local/restart.sh --no-build

# 或通过 pnpm 脚本
pnpm local start
pnpm local:stop
pnpm local:test
pnpm local:restart
```

`deploy/local/restart.sh` 面向能看到真实服务进程的 shell（例如 DSH agent 的
danger-full-access shell）：它按配置端口查找监听者，而不是信赖可能在命名空间内的 PID 文件；先构建
再停旧进程、清理过期的状态文件，然后启动并做健康检查。在 PID 命名空间沙箱里启动的服务无法被另一个
命名空间的 `run.sh stop/restart` 发信号，此时需要该脚本或从宿主 shell 操作。

本地运行默认使用 `127.0.0.1:18788` 与 `./app-data`；可用 `--port`、`--host`、`--app-data DIR`（或
`BROOK_PORT`、`BROOK_HOST`、`BROOK_APP_DATA`）覆盖。`--no-build` 复用已有构建产物，
`--foreground` 让进程留在当前终端。PID、日志与状态文件位于 `.local/local-run/`。
