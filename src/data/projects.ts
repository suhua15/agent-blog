import type { Project } from "@/types";

/**
 * 项目数据 —— P1 静态占位
 * P4 内容阶段：替换为数据库查询
 */
export const PROJECTS: Project[] = [
  { slug: "kvstore", name: "kvstore", lang: "Go", desc: "纯 Go 实现的嵌入式键值存储，基于 LSM-Tree，支持批量写入与快照恢复。", tags: ["database", "storage"] },
  { slug: "termfolio", name: "termfolio", lang: "TS", desc: "终端风格个人主页生成器。写一份 JSON，自动生成极简作品集页面。", tags: ["cli", "generator"] },
  { slug: "dotfiles", name: "dotfiles", lang: "sh", desc: "我的开发环境配置：neovim / tmux / zsh，一键安装，处处可用。", tags: ["tooling", "neovim"] },
  { slug: "monosnap", name: "monosnap", lang: "Swift", desc: "macOS 极简截屏标注工具，一个窗口，零学习成本。", tags: ["macos", "ui"] },
];
