#!/usr/bin/env bash
# 密钥库 APK 构建脚本
#   用法: bash build-apk.sh
#   产物: 密钥库-v1.3.0.apk（项目根目录）
#
# 依赖项目内自带的便携工具链（.toolchain/），不污染系统环境。
# 签名密码从 android/keystore/keystore.properties 读取（该文件已 gitignore，不入库）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TC="$ROOT/.toolchain"
export JAVA_HOME="$TC/jdk/jdk-17.0.2"
export ANDROID_HOME="$TC/android-sdk"
export PATH="$JAVA_HOME/bin:$PATH"

GRADLE="$TC/gradle-8.7/bin/gradle.bat"
BT="$ANDROID_HOME/build-tools/34.0.0"
KS="$ROOT/android/keystore/keyvault.jks"
KSP="$ROOT/android/keystore/keystore.properties"
OUT="$ROOT/密钥库-v1.3.0.apk"

# 签名密码从本地 keystore.properties 读取（该文件不入库）
if [ ! -f "$KSP" ]; then
  echo "!! 缺少 $KSP —— 请先创建，内容："
  echo "     storePassword=你的密码"
  echo "     keyAlias=keyvault"
  echo "     keyPassword=你的密码"
  exit 1
fi
KS_PASS="$(grep -E '^storePassword=' "$KSP" | head -1 | cut -d= -f2-)"
KEY_PASS="$(grep -E '^keyPassword=' "$KSP" | head -1 | cut -d= -f2-)"

echo "==> 1/5 同步前端到 assets"
cp "$ROOT/API密钥管理器.html" "$ROOT/android/app/src/main/assets/index.html"

echo "==> 2/5 构建 release APK"
cd "$ROOT/android"
"$GRADLE" clean assembleRelease --no-daemon --console=plain -q

echo "==> 3/5 显式重签（v1+v2+v3 三方案）"
SRC="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
TMP="$ROOT/.build_unsigned_tmp.apk"
rm -rf "$TMP"
cp "$SRC" "$TMP"
"$JAVA_HOME/bin/java" -jar "$BT/lib/apksigner.jar" sign \
  --ks "$KS" --ks-key-alias keyvault \
  --ks-pass "pass:$KS_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT" "$TMP"
rm -f "$TMP" "$OUT.idsig"

echo "==> 4/5 校验签名"
"$JAVA_HOME/bin/java" -jar "$BT/lib/apksigner.jar" verify --verbose "$OUT" | sed 's/^/    /'

echo "==> 5/5 校验权限（仅允许生物识别普通级权限，禁止联网/存储/通讯录等）"
# 允许白名单：USE_BIOMETRIC / USE_FINGERPRINT（生物识别，normal 级，无需授权，不联网）
BAD_PERMS="$("$BT/aapt2.exe" dump permissions "$OUT" \
  | grep "uses-permission" \
  | grep -viE "USE_BIOMETRIC|USE_FINGERPRINT" || true)"
if [ -n "$BAD_PERMS" ]; then
  echo "    !! 检测到未预期的权限："
  echo "$BAD_PERMS" | sed 's/^/       /'
  exit 1
fi
echo "    权限合规（仅生物识别普通级权限）"
"$BT/aapt2.exe" dump permissions "$OUT" | sed 's/^/      /'

echo ""
echo "完成: $OUT"
ls -lh "$OUT" | awk '{print "    大小:", $5}'
