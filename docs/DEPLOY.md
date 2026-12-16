# KinePilot 云端全栈部署指南（GitHub + Vercel + Render / Railway）

> **免责声明：** 本项目为黑客松演示原型，仅使用模拟病历与志愿者测试数据，非医疗器械或临床建议。

---

## 1. 部署架构总览

```text
[用户浏览器 (HTTPS)]
        │  页面 & 离线 MediaPipe 3D 模型 (/vendor/*.wasm, *.task，本地摄像头直跑)
        ▼
[Vercel (Next.js App Router, Root Directory = frontend)]
        │  Next.js rewrites: /api/*  ──▶  ${NEXT_PUBLIC_API_ORIGIN}/api/*
        ▼
[Render 或 Railway (FastAPI backend: server.py + SQLite + seed_demo.py)]
        │  可选调用：Gemini API (gemini-3.5-flash) / Telegram Bot / SMTP
```

**核心优势：**
- **全站原生 HTTPS**：浏览器端无需额外配置证书即可正常调用 `getUserMedia` 摄像头。
- **同源代理免跨域**：`frontend/next.config.ts` 将所有 `/api/*` 请求在 Vercel 服务端直接转发到后端域名，前端无 CORS 跨域报错，同时自动去掉环境变量末尾多余的 `/`。
- **内置弹性与兜底**：`frontend/src/lib/api.ts` 已针对跨区网络与免费版后端冷启动将超时上调至 `6–12s`；若后端休眠超时，前端自动降级到 `Demo Mock` 模式保证界面不崩。

---

## 2. 仓库内已配好的部署文件

| 文件 | 平台 | 作用 |
|---|---|---|
| `render.yaml` | Render | 一键 Blueprint 配置（Python 3.12.8、自动执行 `seed_demo.py`、监听 `$PORT`、健康检查 `/api/health`） |
| `railway.json` | Railway | Nixpacks 构建与启动命令、健康检查 `/api/health`（60s 超时）、失败自动重启 |
| `Procfile` | Railway / 通用 PaaS | 标准 Web 启动命令兜底 |
| `frontend/vercel.json` | Vercel | 为 `/vendor/*` 离线 MediaPipe 模型开启 1 年强缓存，并配置 `Permissions-Policy: camera=(self)` 允许同源摄像头 |
| `frontend/next.config.ts` | Vercel | 读取 `API_ORIGIN` 或 `NEXT_PUBLIC_API_ORIGIN`，去除末尾 `/` 后代理 `/api/:path*` |

---

## 3. 部署前准备（GitHub）

确认你要部署的分支（例如 `main` 或 `dev-cxy`）已经包含了上述配置文件并推送到 GitHub 仓库（如 `GENiE-LinkPilot-XMUM/GENE-Link`）。

> **安全提醒：** 已确保 `frontend/package.json` 中的 `next` 升级至 `^15.5.31`（修复 CVE-2025-66478），可正常通过 Vercel 构建安全扫描。

---

## 4. 第一步：部署后端（Render 与 Railway 二选一）

**务必先部署后端拿到公网 HTTPS 域名，再配置并部署前端。**

### 方案 A：Render（免费档无需绑卡，有 `render.yaml`）

#### 方式 1：Blueprint 一键导入（推荐）
1. 登录 [render.com](https://render.com) → 点击 **New +** → **Blueprint**。
2. 选择你的 GitHub 仓库与目标分支（`main` 或 `dev-cxy`），Render 会自动识别根目录下的 `render.yaml`。
3. 如需启用真实大模型和推送，在弹窗中填入可选环境变量（留空则自动使用规则引擎与预览模式）：
   - `GEMINI_API_KEY`：Gemini API Key（启用真实规划 Agent、Care Agent 与 Red-team 测试）
   - `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID`：Telegram 机器人凭证（启用真实缺勤催练消息）
   - `KINEPILOT_DB`：可选，数据库文件路径（默认当前目录 `kinepilot.db`）
4. 点击 **Apply** 开始部署。

#### 方式 2：手动创建 Web Service
1. **New +** → **Web Service** → 连接 GitHub 仓库。
2. 参数填写：
   - **Root Directory**：留空
   - **Runtime**：`Python 3`
   - **Build Command**：`pip install -r requirements.txt`
   - **Start Command**：`python seed_demo.py && uvicorn server:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path**：`/api/health`
3. Environment Variables 添加 `PYTHON_VERSION` = `3.12.8`，按需补充 `GEMINI_API_KEY` 等变量。

### 方案 B：Railway（不休眠，现场演示更稳）
1. 登录 [railway.com](https://railway.com) → **New Project** → **Deploy from GitHub repo** → 选择仓库。
2. Railway 会自动读取根目录下的 `railway.json` 和 `Procfile`。
3. 在 **Variables** 中按需添加 `GEMINI_API_KEY`、`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`。
4. 进入 **Settings → Networking**，点击 **Generate Domain** 生成公网 HTTPS 域名。

### 后端部署验收
部署完成后，在浏览器打开：
```text
https://<你的后端域名>/api/health
```
返回类似 JSON 即代表后端正常上线：
```json
{
  "ok": true,
  "agent": "llm",
  "model": "gemini-3.5-flash",
  "telegram": false
}
```
*(若未配 `GEMINI_API_KEY`，`"agent"` 会显示 `"rules"`，属于正常降级。)*

---

## 5. 第二步：部署前端（Vercel）

1. 登录 [vercel.com](https://vercel.com) → **Add New…** → **Project** → 导入同一个 GitHub 仓库。
2. **关键配置（务必逐项核对）：**
   - **Framework Preset**：`Next.js`
   - **Root Directory**：点击 **Edit**，选择 **`frontend`**（⚠️ 必改，否则会找不到 `package.json`）
   - **Production Branch**：与你推送的分支一致（`main` 或 `dev-cxy`）
3. **Environment Variables** 添加一条：
   - **Name**：`NEXT_PUBLIC_API_ORIGIN`（或 `API_ORIGIN`）
   - **Value**：`https://<你的后端域名>`（例如 `https://kinepilot-api.onrender.com`，带不带末尾 `/` 均可，已自动兼容）
4. 点击 **Deploy**，等待 1–2 分钟构建完成即可访问前端 HTTPS 地址（如 `https://kinepilot.vercel.app`）。

> **重要提醒：** `frontend/next.config.ts` 的 `rewrites` 是在 **Vercel 构建阶段** 注入的。如果后续你更换了后端域名并修改了 `NEXT_PUBLIC_API_ORIGIN`，必须进入 Vercel 项目的 **Deployments → 右侧菜单 → Redeploy** 重新构建一次才会生效。

---

## 6. 第三步：上线后全链路验收清单

1. **右上角状态灯**：打开 `https://<你的前端域名>/dashboard`，右上角应显示 **`API Live`**（绿点），且 ROM 曲线展示 `Alex`、`Mei`、`Sam` 中的 10 天演示故事。
2. **Onboarding PDF 解析**：进入 `/onboarding`，上传 `samples/Simulated_ACL_Week4_Discharge.pdf`，确认页面显示 `parsed server-side`。
3. **HTTPS 摄像头与离线模型**：进入 `/train`，点击 **`Enable camera`** 确认摄像头授权弹窗正常，绿/红骨架与 `3D world_landmarks` 角度平滑跳动；点 **`Simulated Pose`** 可在无摄像头设备上验证完整流程。
4. **安全护栏验证**：训练结束将疼痛滑块拉到 `VAS >= 6` 提交，确认触发红色 **`SAFETY PAUSE`** 与 `0 reps` 拦截。
5. **临床分诊与红队测试**：进入 `/clinician`，确认可以看到风险患者（Mei / Sam），点击 **Run now**（Care agent）和 **Run test**（Red-team test）均能返回真实日志。

---

## 7. 常见排查（Troubleshooting）

| 现象 | 原因 | 解决方法 |
|---|---|---|
| Render 免费版首次打开右上角显示 `Auto`（离线兜底） | Render 免费实例 15 分钟无请求会自动休眠，唤醒需要 30–50 秒 | 先访问一次 `https://<后端域名>/api/health` 唤醒，再刷新前端页面 |
| 昨晚录入的测试数据第二天重置回默认演示数据 | Render/Railway 免费容器磁盘非持久化，每次重启执行 `python seed_demo.py` 重新初始化 | 属于预期演示行为；如需持久化需挂载 Volume 并将 `KINEPILOT_DB` 指向持久化目录 |
| Vercel 构建日志报错找不到 `package.json` | 忘记设置前端根目录 | Vercel **Settings → General → Root Directory** 改为 `frontend` 后 Redeploy |
| 前端请求 `/api/*` 返回 404 或一直走 Mock | `NEXT_PUBLIC_API_ORIGIN` 未配、写错，或配完后没 Redeploy | 检查后端 `/api/health` 可访问后，在 Vercel 核对环境变量并触发一次 **Redeploy** |
