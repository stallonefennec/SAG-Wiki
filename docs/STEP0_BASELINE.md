# STEP 0：上游基线与技术审查记录

- **上游仓库**：`https://github.com/Zleap-AI/SAG-Wiki`
- **Fork 仓库**：`https://github.com/stallonefennec/SAG-Wiki`
- **基线版本**：`v0.4.8`（2026-12-04 发布）
- **基线 Commit SHA**：`4a708be05d5367bacf4c5e9930eceb3b46588e38`
- **可回滚基线分支**：`baseline/upstream-v0.4.8`
- **开发分支**：`axiom/dev`

## 许可证与第三方依赖审查
- 上游主许可证：MIT License（`Copyright (c) 2026 sag contributors`），必须保留原始 `LICENSE` 与版权声明。
- 内置第三方许可清单（`src-tauri/licenses/`）：ANYDOC (MIT)、BITS-UI (MIT)、GRAPH-VIEW / sigma (MIT)、LUCIDE (ISC)、MORPHDOM (MIT)、OBSIDIAN-IMPORTER (MIT)、PELE (MIT)、SHADCN-SVELTE (MIT)、TEXTFOLD (Apache-2.0)。
- Windows 运行时二进制：`qpdf 12.4.2` (Apache-2.0)、`pdfium` (BSD-3-Clause / Apache-2.0)。

## 技术栈确认
- 前端：Svelte 5 + TypeScript 5.7 + Vite 6 + Vitest 5（CI 使用 Node 24.13.0）
- 桌面壳：Tauri 2 + Rust 2021 + NSIS Windows 安装程序（`src-tauri/tauri.windows.conf.json`）
- 核心引擎：Rust（`core/`、`cli/`、`client/`、`protocol/`）+ 内嵌 SQLite (`rusqlite 0.37 bundled`) + `anydoc` / `pdf-inspector` / `pdfium-render` + Windows 原生 OCR (`windows::Media::Ocr`) + 可选 Docling OCR。

## 复用与裁剪矩阵
- **直接复用**：`core/src/store*.rs`（本地 SQLite 持久化）、`indexer.rs` / `folder_index.rs` / `retrieval.rs` / `document_text.rs` / `office_text.rs` / `conversion/*`（文件提取、索引与 OCR）、`agent.rs` / `agent_artifacts.rs`、`src-tauri/` Windows NSIS 与单实例壳。
- **深度裁剪（STEP 2）**：外部 AI API Key 配置体系（`ApiSettings.svelte`、`ApiKeyScope.svelte`、`MineruSettings.svelte`、`core/src/mineru.rs`）、Web Clipper / 浏览器扩展（`browser-extension/`、`WebClipper.svelte`、`src-tauri/src/web_clipper.rs`）、在线云端导入与外部分享（`ApifyImport.svelte`、`OnlineImport.svelte`、`Share*.svelte`、`core/src/online_import/`、`core/src/chat_import/`、`src-tauri/src/share.rs`）、上游签名更新配置（Zleap-AI updater pubkey）。
- **核心新增/重构（STEP 3–5）**：AGY CLI 执行后端（复用 WSL/Windows 已有授权 + 120s 硬性全程总超时）、Axiom Memory 永久记忆系统、Agent First 主动证据矛盾与缺口发现引擎。
