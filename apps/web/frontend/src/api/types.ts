/**
 * 后端接口的数据形状。
 *
 * 字段名与 `apps/web/backend/src/sandbox_console/schemas.py` 一一对应，
 * 后端用蛇形命名，前端不做转换（少一层映射就少一处出错的地方）。
 */

/** 列表项：名字 / 状态 / 镜像 / 创建时间。 */
export interface SandboxSummary {
  name: string;
  state: string;
  state_label: string;
  image: string;
  created_at: string;
}

/** 用户声明的挂载。 */
export interface MountInfo {
  host_path: string;
  container_path: string;
  read_only: boolean;
  role: string;
}

/**
 * 一条注入声明（`InjectionInfo`）。
 *
 * **只暴露元数据**：没有托管副本的宿主路径、没有 inode、没有正文。
 * 刷新端点只按 `entry_id` 定位（宿主源 / 副本 / 容器目标一律由服务端从
 * 实例元数据查得，前端不许指定路径）。
 */
export interface InjectionInfo {
  /** 条目标识（刷新端点的唯一入参；稳定，不随路径变化）。 */
  entry_id: string;
  /** 已校验的宿主源绝对路径。 */
  source_path: string;
  /** 容器内目标路径（只读挂载点）。 */
  container_path: string;
  /** 条目种类：file（普通文件）/ directory（目录）。 */
  kind: 'file' | 'directory';
  /** 容器内是否只读（注入通道恒为只读）。 */
  read_only: boolean;
  /** 当前沙箱状态下这条**能否刷新**（沙箱运行中才为 true）。 */
  can_refresh: boolean;
}

/** 单个沙箱的完整信息。`env` 只回键名，值固定为 `***`。 */
export interface SandboxDetail {
  name: string;
  state: string;
  state_label: string;
  image: string;
  image_source: string;
  created_at: string;
  updated_at: string;
  system_user: string;
  uid: number;
  gid: number;
  home: string;
  subid_start: number;
  subid_length: number;
  socket_path: string;
  socket_mount_path: string;
  container_name: string;
  container_id: string;
  network_name: string;
  network_owned: boolean;
  unit_path: string;
  mounts: MountInfo[];
  /**
   * 注入声明清单（**additive**：旧后端不返回这个字段）。
   *
   * 字段缺失与空列表同义：都没有可刷新的条目，界面不出现刷新入口。
   */
  injections?: InjectionInfo[];
  dependency_containers: string[];
  command: string[];
  env: Record<string, string>;
  workdir: string;
}

/** 沙箱连接方式与命令提示。 */
export interface ConnectionInfo {
  socket_path: string;
  container_name: string;
  exec_command: string;
  docker_command: string;
  notes: string[];
}

/** 创建沙箱的结果：`steps` 是固定 7 步名称。 */
export interface CreateSandboxResponse {
  metadata: SandboxDetail;
  connection: ConnectionInfo;
  steps: string[];
}

/** 删除前的回收清单。 */
export interface ReclaimPlan {
  sandbox_name: string;
  items: string[];
  untouched_note: string;
  user_mounts: string[];
  incomplete: boolean;
}

/** 删除沙箱的结果。 */
export interface DeleteSandboxResponse {
  name: string;
  existed: boolean;
  removed: string[];
  failed: string[];
  plan: ReclaimPlan | null;
}

/** 服务自检。 */
export interface HealthResponse {
  status: string;
  version: string;
  data_root_configured: boolean;
  /**
   * 接口版本（**兼容判定的唯一口径**）。
   *
   * **可选**：历史后端（含 0.1.0）没有这个字段——缺失即「未知」，
   * 前端据此降级展示，不当成兼容。
   */
  api_version?: number;
  /**
   * 构建短哈希（打包流程注入 `SANDBOX_BUILD`，开发环境是占位值）。
   *
   * **可选**：历史后端没有这个字段，缺失时降级展示。
   */
  build?: string;
}

/** 宿主本地镜像项。 */
export interface HostImage {
  reference: string;
  image_id: string;
  size_bytes: number;
  created_at: string;
}

/** 代理容器的存在与运行状态。 */
export interface ProxyContainerStatus {
  exists: boolean;
  running: boolean;
}

/** 代理状态。 */
export interface ProxyStatus {
  container: ProxyContainerStatus;
  healthy: boolean;
  tcp_ok: boolean;
  ca_fetchable: boolean;
  detail: string;
  cache_size_bytes: number;
  certificate_ready: boolean;
  proxy_url: string;
}

/**
 * 一条拉取过的镜像（镜像缓存清单数组的一项）。
 *
 * 口径（方案 C「拉过就算」）：manifest 文档在缓存即入列，**不做 blob 完整性
 * 拦截**（声明的 blob 在不在缓存都不影响上榜）。字段与核心包
 * `CacheScanResult` `to_payload()` 逐字段对应（蛇形命名，前端不做转换）。
 */
export interface CachedImage {
  /** 仓库名（如 `library/nginx`）。 */
  repo: string;
  /** 指向同一 digest 的标签列表（digest 直拉时为空数组）。 */
  tags: string[];
  /** 顶层摘要（多架构即 index 摘要、单架构即 manifest 摘要）。 */
  digest: string;
  /** 镜像链的声明字节数（manifest 文档声明的 config + layers）。 */
  total_size_bytes: number;
  /** 缓存时间（参与条目的 manifest 缓存文件里最新的 mtime，ISO 8601 UTC）。 */
  cached_at: string;
}

/** 镜像缓存清单（`GET /api/proxy/cache/images?format=json`）。 */
export interface CacheImagesResponse {
  /** 扫描结果的生成时间戳（ISO 8601 UTC；TTL 内重复请求不变）。 */
  generated_at: string;
  /** 拉取过的镜像清单（manifest 在缓存即条目）。 */
  images: CachedImage[];
  /** 枚举到的合法缓存文件数。 */
  total_files: number;
  /** 其中识别为 blob 的条目数。 */
  blob_files: number;
  /** 脏条目数（跳过只影响条目数、不报错）。 */
  skipped_files: number;
}

/** 重启代理的结果：状态字段 + CA 相关结论。 */
export interface ProxyRestartResult extends ProxyStatus {
  restarted: boolean;
  ca_changed: boolean;
  ca_reinstalled: boolean;
  message: string;
  reinstalled_users: string[];
  failed_users: string[];
}

/** 新建终端会话的结果。 */
export interface TerminalSession {
  session_id: string;
  sandbox: string;
  container_name: string;
  cols: number;
  rows: number;
  state: string;
  created_at: string;
}

/** 终端会话表的一行（会话元数据）。 */
export interface TerminalSessionRecord {
  session_id: string;
  sandbox_name: string;
  container_name: string;
  system_user: string;
  created_at: string;
  last_attached_at: string;
  state: string;
  exit_code: number | null;
  /** 会话结束的原因（未结束为空）：exited / closed_by_user / shutdown。 */
  exit_reason: string | null;
  pid: number;
  cols: number;
  rows: number;
  attached_count: number;
  host_pid: number;
}

/** 删除终端会话的结果。 */
export interface TerminalSessionDeleteResult {
  session_id: string;
  /** 移除前的会话状态（running / exited）。 */
  state: string;
  /** 关闭流程是否走完（false = 记录已删，但关闭流程未走完）。 */
  closed: boolean;
  /** 会话记录文件是否确实删掉了。 */
  removed: boolean;
}

/** 创建沙箱的请求体。字段与后端 `CreateSandboxRequest` 一致。 */
export interface CreateSandboxRequest {
  name: string;
  image?: string | null;
  image_source?: 'auto' | 'host';
  mounts?: string[];
  /**
   * 注入文件声明，格式 `宿主路径:容器路径`（固定两段）。
   *
   * 平台把宿主文件复制到沙箱用户家目录后，以只读方式挂进容器。
   */
  files?: string[];
  /**
   * 容器启动命令。
   *
   * 字符串按 shell 引号规则切分；数组原样当参数元组用（后端契约两种都收）。
   */
  command?: string | string[] | null;
  env?: Record<string, string>;
  workdir?: string | null;
  network?: string | null;
}

/**
 * 启动模板的配置体（七项全选填）。
 *
 * **字段缺失与字段填了空值不是一回事**：用户没填过的字段不会出现在
 * 配置体里（服务端按 `exclude_unset` 落盘），前端合并时也按「出现即
 * 整体替换、缺失即保持现状」处理。
 */
export interface TemplateConfig {
  image?: string | null;
  mounts?: string[];
  /**
   * 注入文件声明，格式 `宿主路径:容器路径`（固定两段）。
   *
   * 平台把宿主文件复制到沙箱用户家目录后，以只读方式挂进容器。
   */
  files?: string[];
  /**
   * 容器启动命令。
   *
   * **字符串与字符串数组都合法**（后端契约 `str | list[str] | null`）：
   * 字符串按 shell 引号规则切分，数组原样当参数元组用。数组命令在前端
   * 没有对应的输入框（表单只有一行命令输入框），加载模板时进隐藏状态透传。
   */
  command?: string | string[] | null;
  workdir?: string | null;
  env?: Record<string, string>;
  network?: string | null;
}

/** 启动模板。标识由服务端生成，与名称解耦（重命名不影响标识）。 */
export interface Template {
  id: string;
  name: string;
  config: TemplateConfig;
  created_at: string;
  updated_at: string;
}

/** 删除模板的结果：`deleted` 是模板记录文件是否确实删掉了。 */
export interface TemplateDeleteResult {
  id: string;
  deleted: boolean;
}

/**
 * 一条端口转发的记录（`ForwardModel`）。
 *
 * **没有宿主 / 本机端口字段**：链路两点化后后端宿主零端口，
 * 本机端口由**桌面端**持有（不进平台记录）。
 */
export interface ForwardModel {
  /** 转发标识（12 位十六进制）。 */
  id: string;
  /** 所属沙箱名。 */
  sandbox: string;
  /** 转发目标端口（容器端口）。 */
  container_port: number;
  /** 转发状态：running（可用）/ stopped（已随沙箱停止，记录保留）。 */
  state: string;
  created_at: string;
  updated_at: string;
}

/** 停止端口转发的结果。 */
export interface ForwardDeleteResponse {
  /** 被停止的转发标识。 */
  id: string;
  /** 确实处理掉的条目。 */
  removed: string[];
  /** 尝试过但没成功的条目（带原因，如实上报，不吞掉）。 */
  failed: string[];
}

/**
 * 一次性票据（`POST /api/auth/ticket`）。
 *
 * 浏览器发起的 WebSocket 不能设自定义头，所以先用 Bearer 换一张票据，
 * 再以 `?ticket=` 带上；票据 30 秒过期、用过即废。
 */
export interface AuthTicketResponse {
  /** 票据本体。 */
  ticket: string;
  /** 有效期（秒）。 */
  expires_in: number;
}

/** 目录列表的一项（`GET /api/sandboxes/{name}/files/list`）。 */
export interface FileListEntry {
  /** 条目名称（空格 / 中文 / 换行保真；隐藏文件也在内）。 */
  name: string;
  /** 条目类型：file / dir / special（FIFO·设备·套接字·其它）。 */
  kind: 'file' | 'dir' | 'special';
  /** 字节数（目录与特殊文件为 0）。 */
  size: number;
  /** 修改时间（Unix epoch 秒）。 */
  mtime: number;
}

/** 上传结果（`POST /api/sandboxes/{name}/files/upload`）。 */
export interface FileUploadResponse {
  /** 容器内目标路径（与请求一致）。 */
  path: string;
  /** 实际写入的字节数。 */
  bytes: number;
}
