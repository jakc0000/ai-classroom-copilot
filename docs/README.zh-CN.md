# AI Classroom Copilot 中文文档

AI Classroom Copilot 是一个面向课堂场景的实时翻译与学习辅助 MVP。它可以接收浏览器麦克风音频，生成英文转录和中文翻译，并利用最近的课堂上下文回答问题、整理课程摘要。

## 主要功能

- 创建和管理课堂会话
- 浏览器麦克风实时音频传输
- 英文语音识别与中文字幕
- 基于近期课堂内容的 AI 问答
- 课程结束后的中文摘要
- 学习者资料、知识库和模型档位配置
- SQLite 本地持久化
- 无 API 密钥时可使用演示模式

## 技术结构

项目采用单体 Node.js 服务，便于快速部署和演示：

- `public/`：浏览器页面、样式和前端交互
- `src/server.js`：HTTP 与 WebSocket 服务入口
- `src/services/`：语音识别、翻译、上下文和模型调用
- `src/storage/`：SQLite 数据访问及用户设置
- `knowledge/`：示例知识库
- `models/`：模型档位和价格配置
- `souls/`：不同课堂助手角色配置
- `tests/`：冒烟测试

## 环境要求

- Node.js 20 或更高版本
- npm
- `sqlite3` 命令行工具

## 本地运行

```bash
npm install
cp .env.example .env
npm start
```

打开 `http://localhost:3000`。

如果不配置 `OPENAI_API_KEY`，系统会进入演示模式，以示例数据展示转录、翻译、问答和课程流程。

开发模式：

```bash
npm run dev
```

## 配置

所有本地配置都放在 `.env` 中。该文件已被 Git 忽略，不应提交到公开仓库。

常用变量：

| 变量 | 用途 |
| --- | --- |
| `PORT` | HTTP 服务端口，默认 `3000` |
| `HOST` | 监听地址 |
| `DATABASE_PATH` | SQLite 数据库位置 |
| `OPENAI_API_KEY` | OpenAI API 密钥 |
| `OPENAI_TEXT_MODEL` | 文本模型 |
| `OPENAI_TRANSCRIBE_MODEL` | 语音转录模型 |
| `TRANSLATION_PROVIDER` | 翻译服务提供方 |
| `SECOND_PASS_PROVIDER` | 二次校正服务提供方 |
| `AUTH_USERNAME` | 课堂登录用户名 |
| `AUTH_PASSWORD` | 课堂登录密码 |
| `AUTH_SESSION_SECRET` | 登录会话签名密钥 |

Google Speech、Google Translation 和 Gemini 的可选变量可参照 `.env.example`。

生产环境请使用强密码和足够长的随机会话密钥，并将数据库放在仓库目录之外，例如：

```env
DATABASE_PATH=/var/lib/ai-classroom-copilot/classroom.sqlite
```

## 使用流程

1. 登录课堂助手。
2. 创建或开始一节课。
3. 允许浏览器使用麦克风。
4. 系统显示英文转录和中文翻译。
5. 在 AI Chat 中针对课堂内容提问。
6. 结束课程并生成中文摘要。

## 测试

```bash
npm run test:smoke
```

测试覆盖字幕忠实度、上下文合并和 Google 服务模式。发布前应确保三项测试全部通过。

## 数据与隐私

仓库不会包含真实 API 密钥、课堂数据库、学习者档案或上传内容。以下内容由 `.gitignore` 排除：

- `.env` 和其他本地环境配置
- `data/*.json`、SQLite 数据库及其日志文件
- `data/uploads/` 和索引目录
- `node_modules/`、日志和临时文件

公开分支中只保留空的 `data/` 目录。部署时产生的课堂记录应保存在私有持久化目录，并按需要设置备份和访问控制。

## API 概览

- `POST /api/sessions`：创建课程会话
- `GET /api/sessions/:id`：读取课程会话
- `POST /api/sessions/:id/end`：结束课程
- `GET /api/sessions/:id/summary`：读取课程摘要
- `POST /api/chat`：课堂上下文问答
- `POST /api/sessions/:id/uploads`：上传接口占位
- `GET /api/health`：健康检查
- `WebSocket /ws/session/:id/audio`：实时音频流

## 当前限制

- 这是 MVP，并非经过全面安全审计的生产系统。
- 默认采用单体服务和单机 SQLite，不适合高并发多实例部署。
- PDF、PPT 和图片的 OCR/RAG 上传流程仍是占位实现。
- 上线公网前应增加 HTTPS、反向代理、速率限制和更完善的身份认证。

## 许可证

项目使用 MIT License，可自由使用、修改、分发和商用。
