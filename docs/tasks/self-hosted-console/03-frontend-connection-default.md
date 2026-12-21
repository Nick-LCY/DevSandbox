---
prd: prds/self-hosted-console.md
status: done
---
# 任务：前端连接默认同源、首次只填令牌

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；口径见 [[architecture/decisions/0034-自托管形态采用同端口静态前端与纯API模式并存.md|ADR 0034]]。

## 目标

自托管用户打开页面即处于同源：连接基址默认 = 页面 origin，**只需填平台令牌**即可进入工作台；用户仍可在连接设置里改成其它后端地址。

## 完成标准

- [x] 自托管连接基址默认页面 origin，只填平台令牌即可进入工作台。
- [x] 令牌缺失或无效时有明确提示。
- [x] 可改为其它后端地址，连接与持久化生效。
- [x] 桌面与官方网页连接配置保持原行为。
- [x] 单测覆盖同源默认与改后端路径；同源默认地址 + 仅令牌实测见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 进展

自托管入口 Playwright 验证通过；真实沙箱、终端与文件预览可用，细节见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 依赖

- [[tasks/self-hosted-console/02-unified-dist-meta-injection.md|02 统一 dist 与 meta 注入]]（默认基址来自 meta）。
