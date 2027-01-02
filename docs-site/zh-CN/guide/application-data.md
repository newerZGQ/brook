---
title: 应用数据位置
source: docs/README-FULL.md#application-data-location
---

# 应用数据位置

**Context → Application data** 卡片用于更改应用数据目录（配置、库、项目注册表与项目）。启动时用
`BROOK_APP_DATA` 或 `--app-data` 传入的目录（默认 `./app-data`）是启动目录。保存另一个应用数据
目录会写入 locator 文件 `<launch-dir>/app-data-location.yaml`，并在 Brook 重启后生效；重启前运行
中的进程仍使用当前目录。

- 目标目录已存在 `config.yaml`：Brook 直接切换到该既有应用数据目录，不复制数据。
- 目标目录不存在或为空：Brook 在下次启动时把当前应用数据复制过去一次，并改写 `config.yaml` 与
  `projects.json` 中指向旧目录的路径；旧目录保留为备份。关闭 **Copy existing data** 则从全新的默认
  配置开始。
- 把目录重置回启动目录会删除 locator 文件。

locator 属于启动目录设置：用不同的 `--app-data` 启动会忽略它；复制尚未完成时 worker 进程会拒绝
启动，以便 coordinator 先完成应用。
