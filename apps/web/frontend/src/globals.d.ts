/**
 * 构建期注入的常量（见 `vite.config.ts` 的 `define`）。
 *
 * - `__CONSOLE_VERSION__`：客户端版本号（取 `package.json` 的 `version`，
 *   与发布 tag 同版本统一更新）；
 * - `__CONSOLE_BUILD__`：客户端构建短哈希（取环境变量 `SANDBOX_BUILD`，
 *   与后端同一个变量名）。
 *
 * 两者都是**构建期的字面量替换**。单元测试不经过 vite 的 `define`，运行时
 * 这两个标识符不存在，`src/lib/version.ts` 里有兜底取值（不因此报错）。
 */
declare const __CONSOLE_VERSION__: string | undefined;
declare const __CONSOLE_BUILD__: string | undefined;
