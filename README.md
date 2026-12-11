# 墨墨词文通 (MaiMemo CET-4/CET-6/KaoYan Reader)

一款配合 **墨墨背单词**、**AI 大模型** 与 **云端真题库** 的多考种英语精读与刷题工具（覆盖 **四级 CET-4 / 六级 CET-6 / 考研英语一 / 考研英语二**，支持 Android App 与桌面浏览器预览）。

## 主要功能

- **多考种支持与云端真题库**
  - 支持 **大学英语四级 (CET-4)**、**大学英语六级 (CET-6)**、**考研英语（一）** 与 **考研英语（二）** 专属出题与真题解析流程
  - **云端题库中心**：打开即自动刷新拉取云端真题目录，支持按考种筛选、搜索与一键批量下载；下载后全量离线可用
  - **按年份整套归类的词文书架**：同套真题自动合并为整套卡片并按年份倒序分组，支持搜索、筛选与整套批量删除
- **全题型真题与 AI 练习体系**
  - 阅读与客观题：**仔细阅读**、**15 选 10 选词填空**、**完形填空（4 选 1）**、**长篇段落匹配**、**考研新题型**
  - **听力理解专项**：同时支持原声 MP3 播放（进度条拖拽、`-5s/+5s`、倍速、分节跳转）与无音频文件时的双语音色 TTS 顺播；支持盲听遮罩、交卷后展开文本交互查词
  - **翻译与写作**：自适应四六级汉译英与考研英译汉长难句评分；写作支持核心词实时命中高亮、手写作文拍照识字与 AI 阅卷评分
  - **流畅刷题交互**：精读文章与配套刷题支持标签切换与左右滑屏切换，完整保留各视图滚动阅读进度与作答草稿；支持计时（切出阅读页或切后台自动暂停，阅读原文不暂停）与仅看错题筛选
- **墨墨词汇联动与精读辅助**
  - 同步墨墨单词本与待复习/已学词单，并内置 `14,635` 词本地词库支持按等级离线抽词、拍照/选图识词、错词本、熟词不出题与好句收藏
  - 点词查词弹窗（英/美音标切换、本地释义、助记、词形变化、例句、AI 精讲、TTS 朗读）、段落语法拆解、高频同义替换提炼、听音拼写与闪电刷卡
  - 日间 / 夜间模式自适应与学习统计打卡总览

## 目录结构

```text
├── www/              # 前端页面、核心逻辑、多层端点封装及本地词典 (data/dict.json)
├── android/          # Android WebView 壳工程（原生 TTS、拍照选图桥接、后台每日同步闹钟）
├── tools/            # 辅助脚本（endpoint 封包工具 seal_endpoint.mjs、听力合成 gen_listening_audio.py）
├── tests/            # 核心逻辑单元测试 (Node.js test runner)
├── server.py         # 零依赖本地预览与 CORS 流式代理服务
└── build_apk.ps1     # Windows 一键打包 Release APK 脚本
```

## 快速运行

### 1. 桌面浏览器预览
```bash
python server.py
```
启动后访问 `http://127.0.0.1:8080`。

### 2. 运行单元测试
```bash
node --test tests/test_logic.mjs
```

### 3. 编译 Android Release APK
1. 复制 `android/keystore.properties.example` 为 `android/keystore.properties`，并填写你自己的 `.jks` 签名路径与密码（或设置环境变量 `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD`）。
2. 确保本地已配置 `JAVA_HOME`、`ANDROID_HOME` 和 `gradle`（或在项目根目录放置 `.toolchain/`）。
3. 执行打包：
```powershell
powershell -ExecutionPolicy Bypass -File .\build_apk.ps1
```
打包产物将输出至 `dist/MaiMemo-CET4-Reader.apk`。

## 使用说明与隐私提示

- 本项目**不包含**任何内置的墨墨 API Token 或大模型 API Key。
- 请在应用内 **「我的 -> 🔒 高级配置」** 中填写你自己的墨墨 Token 与 OpenAI 兼容接口地址 / Key；所有凭据与学习记录均仅保存在本地设备存储中。
- 如无 AI Key，也可使用出题弹窗内的「免 Key 提示词」导出提示词给外部 AI 生成后再粘贴导入。
