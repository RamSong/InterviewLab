<div align="center">

# InterviewLab · 腾讯云语音配置（热词 + 替换）

**为 InterviewLab 面试录音识别准备的腾讯云 ASR 词表 —— 让技术术语被听对**

</div>

---

> **独立工具分支**：这个分支只放腾讯云语音识别词表本身，与 `main` 没有共同历史，**不参与主项目合并**。
> 需要的时候直接 checkout 出来用，不要往 `main` 合。

这是我们为 **InterviewLab** 准备的腾讯云语音（ASR）配置，里面只有两样东西：**热词** 和 **替换**。

- **热词**（`hot_*.txt`）：告诉识别引擎这些术语要优先往这个词上靠，识别阶段就把词听对。
- **替换**（`replace_*.txt`）：识别结果里出现误识别词时，出结果后直接改成目标术语。

说白了**热词就是替换**：两张表干的是同一件事 —— 把录音里的技术术语纠正成正确写法，只是一个在识别时加权，一个在出结果后改写。

## 文件

| 文件 | 条数 | 对应岗位 |
| --- | --- | --- |
| `hot_00_general.txt` | 1000 | 综合表（通用术语，所有岗位都用） |
| `hot_01_backend.txt` | 239 | 后端 |
| `hot_02_frontend_mobile.txt` | 235 | 前端 / 移动 |
| `hot_03_database_data.txt` | 214 | 数据库 / 数据 |
| `hot_04_ai_algorithm.txt` | 247 | 算法 / AI |
| `hot_05_cloud_security.txt` | 237 | 云 / 安全 |
| `hot_06_testing_embedded.txt` | 220 | 测试 / 嵌入式 |
| `hot_07_cs_product.txt` | 224 | 计算机基础 / 产品 |
| `replace_01_backend.txt` | 34 | 后端 |
| `replace_02_frontend_mobile.txt` | 30 | 前端 / 移动 |
| `replace_03_database_data.txt` | 31 | 数据库 / 数据 |
| `replace_04_ai_algorithm.txt` | 38 | 算法 / AI |
| `replace_05_cloud_security.txt` | 33 | 云 / 安全 |
| `replace_06_testing_embedded.txt` | 30 | 测试 / 嵌入式 |
| `replace_07_cs_product.txt` | 21 | 计算机基础 / 产品 |

合计：热词 **2616** 条，替换 **217** 条。`README.txt` 是词表自带的原始说明，原样保留。

## 格式

热词：UTF-8 无 BOM，每行一条 `词|权重`。权重只用了 5 和 7（7 是更核心的术语），没有用超级热词。

```
API|7
SDK|7
Git|7
```

替换：UTF-8 无 BOM，每行一条 `候选误识别|目标术语`，固定两列。

```
加瓦|Java
杰威姆|JVM
斯普林布特|SpringBoot
```

## 怎么用

1. 腾讯云控制台 → 语音识别 → 热词管理 / 替换词管理，各建一张词表，把对应的 txt 传上去。
2. 不用全部导入：`hot_00_general` 综合表 + 面试岗位对应的那一组（`hot_0X` + `replace_0X`）就够。
3. 实时识别请求里带上 `hotword_id` 和 `replace_text_id`；其他接口按各自文档传。
4. 建议先只开热词，跑几场真实面试录音，再按实际误识别往替换表里补规则。

## 注意

- 替换表是按常见误识别推出来的，**没有用真实录音验证过**；左右方向（哪边是误识别、哪边是目标术语）上传前先下载控制台样例对一下。
- C++、C# 这类带特殊标点的术语控制台词表不好表达，在应用层按上下文处理。
- 热词权重只有 5 和 7，没有超级热词。