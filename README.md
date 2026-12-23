<div align="center">

# InterviewLab-test · 腾讯云语音测试台

**为 InterviewLab 项目定制的语音测试台 —— 针对腾讯云语音识别（ASR）**

![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square)
![Rust](https://img.shields.io/badge/Rust-stable-000000?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square)
![Windows](https://img.shields.io/badge/Windows-10%2F11%20x64-0078D6?style=flat-square)

</div>

---

> **独立工具分支**：这个分支只放语音测试台本身，与 `main` 没有共同历史，**不参与主项目合并**。
> 需要它的时候直接 checkout 出来用，不要往 `main` 合。

这是我们为 **InterviewLab** 项目定制的语音测试台，专门**针对腾讯云语音识别**做链路验证：配好腾讯云 AppID / SecretId / SecretKey 与一个 OpenAI 兼容文本模型后，说一句话就能看出**多久听到回答、时间花在哪一步**，用来决定面试客户端将来选哪种语音链路。识别走腾讯云实时 ASR 与一句话识别，播报走腾讯云 TTS，文本模型只做 OpenAI 兼容的 Chat Completions。

腾讯云密钥与模型密钥只在「设置」页填写、用当前用户 DPAPI 记住，**不随仓库分发**；本地的 `模型和腾讯云.txt` 已被 `.gitignore` 排除，不在分支里。

仅做语音链路选型：**停说后多久能听到回答，时间花在哪一段**。Windows 10/11 x64、Tauri 2 / Rust / TypeScript。本地桌面运行，不登录、不云同步、不常驻，也不接入面试题库。

仓库内另有 [验收记录](docs/验收记录.md) 与 [开发提示词](docs/开发提示词.md)（本测试台的定制需求原文）。
## 五分钟上手

1. 启动桌面程序，进「设置」。同一账号填腾讯云 AppID、SecretId、SecretKey；模型另填 API 根地址、API Key 和模型 ID。两边都可独立配置。若当前目录旁已有 `模型和腾讯云.txt`，可显式点导入；原文件不会改动。模型使用 Chat Completions，不自动换接口。
2. 到「测试」，先「仅测本机」或录制约三秒普通话，也可导入 WAV。无样本不上传空音频。各云项独立重试；未选择的付费项不会调用。页面标明实际请求、可取消、是否只是列表或任务受理。试听只播放已验证的音频。
3. 回主页可打字，也可按住说话、松开发送或开始通话。实时 ASR 需 AppID。默认半双工，播报时不把麦克风上行；点击「打断并说话」可停止旧轮。仅在确认戴耳机后启用本地自动打断，外放不要开。
4. 诊断右栏读取实际时间点。未发生的阶段为「—」，失败和取消不进入成功统计。送入输出设备回调只是软件估算，**不等同于物理扬声器实测**。

## 源码和构建

前端采用 Node 26.13.0（fnm），开发依赖 Node、Rust stable x86_64-pc-windows-msvc、Visual Studio C++ Build Tools 与 Windows SDK。运行成品无需安装 Node 或 Python。NSIS 默认当前用户安装，未发现 WebView2 时引导下载官方引导器。不接受关闭 TLS 或把秘钥放前端。

```powershell
Set-Location -LiteralPath 'D:\work\202612\tengxun-tts-live-test\InterviewLab-test'
pwsh -NoProfile -File .\tools\build-windows.ps1 -Mode dev
pwsh -NoProfile -File .\tools\build-windows.ps1 -Mode check
pwsh -NoProfile -File .\tools\build-windows.ps1 -Mode build
```

构建成功后，原生程序应位于 `src-tauri\target\x86_64-pc-windows-msvc\release\interviewlab-test.exe`；NSIS 位于同目录下的 `bundle\nsis\`。是否已实际产出，见 [验收记录](docs/验收记录.md)；下发构建步骤不等于已打包。附本地构建脚本和仅手动触发的 Windows CI 工作流，未发布仓库。

## 安全和测试说明

- 直连显式禁用自动代理；系统代理按目标解析 Windows 代理、绕行和 PAC。PAC 不接收鉴权查询串。系统代理要求 NTLM/Kerberos、SOCKS 或复合回退时会报不支持，不偷偷改走直连。循环地址有明确直连例外。
- 记住配置用当前用户范围 DPAPI；关闭记住只持久化非敏感设置。前端提交设置后只收配置状态，不回传密钥、模型根地址、回调/流完整 URL 或完整提示词。源代码、打包、诊断导出均不得包含配置原文件。
- 用测试页勾选后才调用，不在启动或空闲自动跑。标准/大模型/超自然档是**音色档位**，不等于三种传输协议。请求成功不能证明抵扣赠送包；实际计费见账户控制台。
- 异步直播识别需要公网直播流和回调地址，非 HLS；无地址仅验证任务列表。不关闭其它任务。取消后尽力关闭本工具创建的任务；普通录音任务停止轮询不等于云端取消。
- 没有随包绑定任何真人录音。可使用自己有权使用的普通话样本。联通性脚本中的普通话是合成测试语音。
- `tools/verify-services.ps1` 是独立厂商探针，只在明确传入开关时发请求，不是 GUI 端到端测试。结果里的 ms 是探针总耗时，不是主界面 “停说到首声”。机器验证状态以验收记录为准。

参考：[腾讯云 ASR](https://cloud.tencent.com/document/product/1093/134682) · [TTS API](https://cloud.tencent.com/document/api/1073/127845) · [音色列表](https://cloud.tencent.com/document/product/1073/92668) · [Tauri Windows 安装包](https://v2.tauri.app/distribute/windows-installer/) · [Windows DPAPI](https://learn.microsoft.com/en-us/windows/desktop/api/dpapi/nf-dpapi-cryptprotectdata)。
