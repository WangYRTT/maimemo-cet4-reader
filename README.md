# 墨墨词文通 (MaiMemo CET-4 Reader)

一款配合 **墨墨背单词** 与 **AI 大模型** 的英语四级阅读、刷题与词汇巩固工具（支持 Android App 与桌面浏览器预览）。

## 主要功能

- **墨墨词汇联动与离线词库**
  - 同步墨墨单词本与待复习/已学词单，也支持本地 `14,635` 词离线按标签抽词（四级 / 六级 / 考研 / 牛津5000 等）
  - 拍照 / 选图识别生词，支持错词本、熟词不出题（含二次确认）与好句收藏
- **AI 语境短文与四级全题型**
  - 根据目标词汇生成双语阅读短文，正文自动高亮目标词并统计词频覆盖率
  - 内置四级题型：**仔细阅读**、**选词填空**、**段落匹配**、**段落翻译**、**短文写作**（支持拍照识别作文并批改）
  - 支持做题计时（可暂停/继续）、仅看错题筛选、作答进度自动保存
- **精读辅助工具**
  - 点词查词弹窗（英/美音标切换、本地释义、助记、词形变化、例句、AI 精讲、TTS 朗读）
  - 段落翻译/长难句语法拆解、好句摘抄、听音拼写练习、闪电刷卡
  - 日间 / 夜间模式自适应

## 目录结构

```text
├── www/              # 前端静态页面与逻辑 (HTML / CSS / ES Modules + 本地词典 data/dict.json)
├── android/          # Android WebView 壳工程（原生 TTS、拍照选图桥接、后台每日同步闹钟）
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
- 安装或启动后，请在应用内 **「我的 -> 接口与密钥配置」** 中填写你自己的墨墨 Token 与 OpenAI 兼容接口地址 / Key；所有凭据与学习记录均仅保存在本地浏览器 / 设备存储中。
- 如无 AI Key，也可使用题型弹窗内的「免 Key 提示词」导出提示词给任意外部 AI 生成再粘贴导入。
