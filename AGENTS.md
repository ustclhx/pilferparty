# 给 AI 助手的规则

## 开子对话：一律用 Orca 派活方式

- 所有子对话（写代码、审查、浏览器、截图、规划）一律用 `orca orchestration worker-start` 开：新子工作区用 `--worktree new-child --repo <项目>`，已有工作区用 `--worktree <选择器>`，指定模型用 `--agent` / `--model`。不用 `orca agent launch`、`orca terminal create` 直接开终端，也不用 dispatch-codex.sh、watch-codex.sh 这类脚本，不靠定时读终端盯 worker：只有派活方式开的子对话做完会给主对话发回执、把它叫醒，直接开的终端做完没人知道。
- 给已开的子对话补活，用 `orca orchestration send --to dispatch:<id>`。
- 主对话每次被叫醒（任何消息），先查自己名下还没收尾的子对话（`orca orchestration worker-list` 或 `orca worktree ps`，加上交接记录），有交回结果、在等回答或停下的先处理，再处理新来的活。结束一轮前，名下每个还在跑的子对话都要是派活方式开的。
