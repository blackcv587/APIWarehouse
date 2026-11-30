# 密钥库（KeyVault）

一个**完全离线**的 API Key 管理工具，Android 单文件应用，支持指纹快速解锁。

- 🔐 主密码 → PBKDF2-SHA256（60 万次）派生密钥 → AES-256-GCM 全库加密，明文只存在解锁后的内存里
- 📵 不申请 INTERNET 权限，彻底离线，密钥不存在被上传的路径（仅申请生物识别的普通级权限）
- 👆 **指纹解锁**：主密码由「必须本人指纹认证才能使用」的 Keystore 密钥加密缓存，指纹验证通过后快速解锁
- 🗂️ **一个服务多把密钥**：同一个 API 主机可挂多把 Key，每把用「分组描述」区分（如生产/测试/开发），主界面一键分别复制
- 📋 每条密钥支持：服务名 / 平台 / API 主机 / 密钥 / 网站 / 标签 / 到期提醒
- 💾 每次改动自动写加密备份到 `下载/KeyVault/auto-backup.json`，清数据/卸载后仍可一键恢复
- 🔒 自动锁定、复制后自动清空剪贴板、禁止截图与最近任务缩略图
- 📲 覆盖安装（同签名 + 递增 versionCode）完整保留数据

## 下载安装

到 [Releases](../../releases) 页面下载最新 `KeyVault-vX.Y.Z.apk`，传到手机安装即可。
首次安装需在系统弹窗中允许「来自未知来源」。

## 检查更新

App 内「设置 → 检查更新」会打开本仓库的 Releases 页面，手动下载最新 APK 覆盖安装即可，数据不会丢失。

## 指纹解锁说明

- 指纹只是「快速解锁」的钥匙，**底层仍是主密码加密**，换机/备份逻辑不受影响
- 启用指纹会先把主密码用 Android Keystore 中「必须本人认证才能使用」的密钥加密缓存
- 一旦增删指纹，该密钥立即作废（`setInvalidatedByBiometricEnrollment`），需重新登录后重开指纹，防止他人录入指纹解锁

## 项目结构

```
API密钥管理器.html        # 前端应用（单文件，纯原生 JS，无任何依赖）
build-apk.sh             # 一键构建 + 重签 + 校验脚本
android/                 # Android 外壳工程
  app/src/main/java/com/akm/keyvault/
    MainActivity.java    # WebView 宿主 + 原生桥 + MediaStore 自动备份
    BiometricHelper.java # 指纹解锁（Keystore + BiometricPrompt）
    JsUtil.java          # JS 字符串安全转义
test_*.js                # 端到端回归测试（puppeteer-core + 系统 Chrome）
```

## 构建

```bash
bash build-apk.sh
```

需要项目内便携工具链（JDK 17 + Gradle 8.7 + Android SDK 34），首次构建前由脚本自行准备。

> ⚠️ 签名密钥位于 `android/keystore/`，**已在 .gitignore 中排除**。请务必自行妥善保管，
> 丢失后无法再发布可覆盖安装的更新。

## 加密设计

| 环节 | 算法 |
|------|------|
| 密钥派生 | PBKDF2-HMAC-SHA256，600,000 次迭代，随机 16 字节盐 |
| 数据加密 | AES-256-GCM（随机 12 字节 IV，认证加密，防篡改） |
| 存储 | 密文（kdf 盐 / iv / ct）落 localStorage，明文仅驻留解锁后内存 |

## 测试

```bash
npm i puppeteer-core --no-save   # 依赖系统 Chrome
node test_e2e.js      # 网页模式 35 项
node test_host.js     # API 主机字段 10 项
node test_native.js   # 原生桥（含检查更新）34 项
node test_backup.js   # 备份导出/导入闭环 14 项
```
