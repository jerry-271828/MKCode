# OHCodium 扩展与 C 调试

## 安装与管理扩展

打开左侧“扩展”视图（Ctrl+Shift+X），按名称搜索，或输入 `@id:vscodevim.vim` 精确定位。安装后可在扩展详情页启用、禁用、更新或卸载。按提示重新加载窗口。键盘、主题、格式化和语言服务都使用同一套扩展管理机制，可按需独立安装。

默认来源是 [Open VSX](https://open-vsx.org/)。使用第三方扩展前请核对发布者、项目地址及许可。部分扩展对编辑器发行版、商业使用或外部服务有额外限制。搜索不到的扩展可以从作者许可的渠道取得 VSIX。

离线安装时，在“扩展”视图右上角的“…”中选择“从 VSIX 安装…”，选择本地文件。安装自包含 VSIX 时，元数据查询失败不影响已完成的本地安装。安装包若依赖其他扩展、语言服务器或首次启动下载，需单独准备这些依赖。

- [VSCodeVim 1.33.1](https://open-vsx.org/extension/vscodevim/vim) 支持本版本编辑器。普通编辑无需安装外部 Vim 或 Neovim。它会接管输入，停用后可恢复编辑器原有按键。
- 如果扩展已安装但命令不可用，在命令面板中运行 `Developer: Show Running Extensions`，再查看“输出”中的扩展宿主日志。检查扩展是否在本工作区禁用、工作区是否受信任，以及本机是否缺少外部工具。
- HAP 启动器把用户数据放在沙箱内的 `/data/storage/el2/base/files/`，用户扩展在其 `extensions/` 下，默认配置在 `User/settings.json`。卸载应用会清除这些数据。

## 编译、运行和调试 C

打开可信的本地项目，保存一个包含 `main` 的 `.c` 文件。编辑器右上角有两个按钮，窄窗口下可展开“…”查找。

| 按钮 | 命令面板名称 | 用法 |
| --- | --- | --- |
| ▶ | Build and Run C File（编译并运行 C 文件） | 保存、编译，在集成终端中运行。使用 `scanf` 时可直接向终端输入。 |
| 带小虫的播放图标 | Debug Active C File（调试当前 C 文件） | 单击行号左侧添加断点，再开始调试。也可按 F5 选择 HarmonyOS C (LLDB)。 |

按 F10 单步执行，按 F5 继续，Shift+F5 停止。内置的 **HarmonyOS C (LLDB)** 通过 VS Code 调试适配器协议调用本机工具链。

单文件调试使用 `gcc` 或 `clang` 加 `-g -O0` 编译。每次启动使用独立的临时输出目录，避免覆盖同名文件或已签名的程序。编译失败请看“输出”中的 HarmonyOS C。调试器使用本机 `lldb-vscode` 或 `lldb-dap`。两者都需要能从应用沙箱访问。

如果自动查找失败，在用户设置中为 `ohcodium.c.compilerPath` 和 `ohcodium.c.adapterPath` 指定可执行文件的绝对路径。可在本机终端运行以下命令检查安装位置。

```sh
command -v gcc
gcc --version
ls "$HOME/.harmonybrew/opt/ohos-sdk-native/llvm/bin/lldb-vscode"
```

已有 Makefile 或 CMake 项目可以沿用自己的构建命令，给编译器加上 `-g` 并保留符号。在 `.vscode/launch.json` 中指定编译好的程序。若需要构建任务，可按 VS Code 约定再设置 `preLaunchTask`。

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "调试本地程序",
      "type": "ohcodium-c",
      "request": "launch",
      "program": "${workspaceFolder}/build/main",
      "cwd": "${workspaceFolder}",
      "args": []
    }
  ]
}
```

省略 `program` 会编译当前文件。使用 `scanf` 等标准输入时可尝试 `"runInTerminal": true`，这依赖调试器和集成终端的支持。解析头文件、跳转定义等语言服务可另装 clangd 扩展并指定本机 `clangd.path`。

## 平台选择

- 补丁 0016 让扩展市场、安装服务和扫描服务统一使用 `openharmony-arm64`。通用包和没有指定平台的包继续按上游规则匹配。同版本有专用包时优先选择专用包。此标识用于本移植版的匹配，Open VSX 是否发布专用包取决于上游。
- 通用标签只代表包的标注。插件可能在运行时另行下载原生组件。本地 VSIX 入口沿用上游实现，手动选择文件前也应核对平台、依赖和来源。
- Linux ARM64、Alpine ARM64 和 OpenHarmony ARM64 的动态加载器、运行库和代码签名要求有差别。Node-API 可以减少 Node 版本间的 ABI 依赖，仍然需要兼容的系统库。直接使用 V8 或 Node C++ API 的模块还要匹配 Electron 的模块 ABI。
- 补丁 0017 适配内置扩展实际加载的 `extensions/node_modules/typescript/lib/_tsserver.js`。补丁 0018 排除主机构建工具、外部平台的 PTY 预编译文件和重复的 rg 程序。运行时使用 HAP 里的 ARM64 库和私有 HNP。

## 复验

在 `ohos_hap` 下运行以下命令。命令行生命周期测试只使用临时用户目录，创建两个自包含 VSIX，屏蔽该测试进程的 TCP 连接，并通过编出的编辑器 CLI 验证安装、重新扫描、升级和卸载。浏览器入口是否真正激活仍需进入编辑器检查。

```sh
node --test tests/*.test.cjs
python3 -B tests/test_package_hap.py
python3 tests/extension_lifecycle.py web_engine/src/main/resources/resfile/resources/app
python3 tools/package_hap.py --check electron/build/default/outputs/default/electron-default-signed.hap
```

C 调试测试在鸿蒙本机启动真实编译器和 LLDB 调试适配器，核对断点、当前行、局部变量、单步、输出和退出码。在其他平台上会跳过需要鸿蒙工具链的测试。按钮测试用模拟的 VS Code 接口调用扩展代码，编译器、程序和标准输入输出使用本机进程。

真机验收可使用新建的临时工作区。先不装 Vim，测试主题切换、格式化、诊断、Git 和 C 调试。再安装 Vim，打开一份可丢弃的文本，分别检查各项。

| 项目 | 操作 |
| --- | --- |
| 模式与组合键 | `i`、Esc、`v`、`R`、Ctrl+R |
| 移动与编辑 | `hjkl`、`w`、`b`、`gg`、`G`、`dd`、`yy`、`p`、`ciw`、`u` |
| 搜索与保存 | `/`、`n`、`N`、`:w`、`:q`、`:wq`，重新打开文件对比内容 |
| 系统交互 | 中文输入法切换、复制粘贴、寄存器、系统快捷键冲突 |
| 持久化 | 配置 Leader 与自定义映射，重启并验证，最后停用或卸载确认键盘恢复 |

## 真机记录

本轮基线为 VSCodium 1.121.03429 和 Code OSS 1.121.0。设备为 MatePad Edge（QXS-W00），HarmonyOS 7.0.0.130，ARM64，API 26。HAP 的目标 API 为 20。下表区分编辑器真机、终端 CLI 和独立调试协议的结果。

| 对象 | 来源与版本 | 已验证 | 仍需验证 |
| --- | --- | --- | --- |
| VSCodeVim | Open VSX，1.33.0 和 1.33.1 | 真机搜索、详情、1.33.1 下载、解压和激活。窗口重载及覆盖安装后仍显示 Normal。CLI 离线安装、重扫、卸载和在线升级通过 | 全套按键、中文输入法、剪贴板和自定义映射 |
| HarmonyOS C (LLDB) | 本工程内置 1.1.0 | 真机显示运行与调试按钮，运行命令激活并调用 gcc，编译输出无错误。独立 DAP 测试通过断点、局部变量、单步、继续和退出 | 编辑器内完整断点流程和交互输入 |
| One Dark Pro | Open VSX，zhuangtongfa.material-theme 3.20.7 | 本机 CLI 离线安装和重扫 | 切换主题 |
| Prettier | Open VSX，esbenp.prettier-vscode 12.4.0 | 本机 CLI 离线安装和重扫 | 格式化和项目配置 |
| ESLint | Open VSX，dbaeumer.vscode-eslint 3.0.34 | 本机 CLI 离线安装和重扫 | 诊断及自动修复 |
| GitLens | Open VSX，eamodio.gitlens 19.8.0 | 本机 CLI 离线安装和重扫 | Git 操作及其运行时要求 |
| clangd | Open VSX，llvm-vs-code-extensions.vscode-clangd 0.6.0 | 本机 CLI 离线安装和重扫 | 编辑器内启动外部语言服务器 |
| TypeScript 服务 | 内置 6.0.3 | 打包产物中的 `tsserver.js` 对 `status` 请求返回成功 | 大型项目回归 |

本轮在 HarmonyOS ARM64 上使用 Node 22.23.2、Code OSS 自带的 esbuild 构建流程和 `vscode-openharmony-arm64-min-packing` 生成应用层。工作台及 Node、Web 两个扩展宿主均由打过补丁的源码编译。非原生内置扩展取自经 SHA-256 校验的同版本 VSCodium ARM64 发行包，Git 和 Microsoft Authentication 两个内置扩展在本机编译。打包时沿用 Linux 的模块排除规则，跳过不适用的原生 MSAL 文件。此流程与主教程的 Linux 全量构建有差别。

18 个补丁按顺序通过重放和差异检查。TypeScript 静态检查、扩展管理和调试相关的上游 17 组共 337 项测试通过，其中启用状态和扩展服务的 135 项使用 jsdom 模拟浏览器。另有 7 项 C 运行和调试测试、6 项打包测试，以及独立的离线安装生命周期测试。

本机 Harmonybrew 的 `gcc` 是 Clang 15.0.4 的兼容命令。独立 DAP 测试使用 SDK 的 `lldb-vscode`，第 5 行断点处读到 13 和 7，单步后得到 20，最终输出 40 并正常退出。独立运行测试读取标准输入 21 后输出 42。测试使用临时文件，未更改用户项目。

本机终端可执行经本机代码签名的静态 ARM64 Linux 程序，带默认 glibc 解释器的样例返回 ENOENT。Linux ARM64 的 `@parcel/watcher` 2.5.6 在 glibc 与 musl 两个版本上均先遇到代码签名限制，本机签名后仍缺少 `libstdc++.so.6`。专门编译的 Node-API 样例可由 Node 22.23.2 和 26.12.1 加载。传统 ABI 127 模块只在前者加载成功，ABI 136 样例被这两个独立 Node 运行时拒绝。这些终端结果不能推断任意外部二进制在 HAP 沙箱中的可执行性。

设备日志还记录了 `@vscode/deviceid` 不识别鸿蒙、系统二进制目录监听受限和 GitHub Raw 连接超时。它们未阻止本次 Open VSX 安装。GitHub Raw 连接失败会影响发行版更新检查和扩展管控清单刷新。Web 宿主的打包与浏览器入口 VSIX 的安装已验证，Web 激活、强制异常恢复、逐项启用和禁用仍需单独回归。

## HNP 代码签名

如果 HAP 验签通过但安装报 `9568407`，先用 `tools/package_hap.py --check` 检查是否有三个 HNP 及其内嵌 ELF 的签名条目。此检查只检查文件和条目是否存在及包内资源是否一致，正式验签仍由 SDK 完成。

本机 SDK 26 自带的原生签名工具曾生成缺少三个 HNP 条目的 HAP。以下可选步骤在鸿蒙开发机生成独立 SDK 目录，通过链接复用原有工具。构建仍由 Hvigor 管理证书和签名参数，原生 SDK 负责 Profile 校验，OpenHarmony 的 Java 签名工具负责 `sign-app`。需要 Python 3.9 以上、JDK，以及已为当前工程和设备配置的签名。仅在遇到缺失条目时使用。

```sh
mkdir -p build
curl -fL -H 'Accept: application/vnd.github.raw+json' \
  https://api.github.com/repos/openharmony/developtools_hapsigner/git/blobs/29af357897990616f17828f969d8b490398df9f7 \
  -o build/hap-sign-tool.jar
# DEVECO_SDK_HOME 指向包含 default/ 的 SDK 根目录
OHCODIUM_SDK_HOME="$(python3 tools/prepare_hnp_sdk.py build/hap-sign-tool.jar)" || exit 1
export OHCODIUM_SDK_HOME
devecocli build --modules electron --product default --build-mode debug
HAP=electron/build/default/outputs/default/electron-default-signed.hap
python3 tools/package_hap.py --check "$HAP"
java -jar build/hap-sign-tool.jar verify-app -inFile "$HAP" \
  -outCertChain build/verified.cer -outProfile build/verified.p7b
```

脚本核对 [OpenHarmony 官方签名工具](https://github.com/openharmony/developtools_hapsigner/blob/24ef0c843d94f68d16975cac42e377f31def48c6/dist/hap-sign-tool.jar) 的 SHA-256，其他版本会被拒绝。SDK 26 旧原生验签器对这版签名可能报 `Invalid extensionNum of SignInfo: 2`。本轮由同版本 Java 验签器完成代码和权限验签，系统已接受签名包并完成首次安装及覆盖安装。执行 `unset OHCODIUM_SDK_HOME` 可恢复默认 SDK 路径。
