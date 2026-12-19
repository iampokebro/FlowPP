#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_DIR="${FLOWPP_LINUX_BUILD_DIR:-$ROOT_DIR/build/linux-release}"
STAGE_DIR="$ROOT_DIR/build/linux-stage/flowpp-linux-x64"
OUT_DIR="$ROOT_DIR/releases/linux"
OUT_ARCHIVE="$OUT_DIR/Flow++-1.2-Linux-x64.tar.gz"

echo "[Flow++] Configuring Linux Release build..."
LLVM_CMAKE_ARGS=()
if [[ -n "${LLVM_DIR:-}" ]]; then
  LLVM_CMAKE_ARGS+=("-DLLVM_DIR=$LLVM_DIR")
else
  for d in /usr/lib/llvm-*/lib/cmake/llvm /usr/lib/cmake/llvm; do
    if [[ -d "$d" ]]; then
      LLVM_CMAKE_ARGS+=("-DLLVM_DIR=$d")
      break
    fi
  done
fi
if [[ -n "${Clang_DIR:-}" ]]; then
  LLVM_CMAKE_ARGS+=("-DClang_DIR=$Clang_DIR")
else
  for d in /usr/lib/llvm-*/lib/cmake/clang /usr/lib/cmake/clang; do
    if [[ -d "$d" ]]; then
      LLVM_CMAKE_ARGS+=("-DClang_DIR=$d")
      break
    fi
  done
fi

cmake -S "$ROOT_DIR" -B "$BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON \
  "${LLVM_CMAKE_ARGS[@]}"

cmake --build "$BUILD_DIR" --target Flow++ FlyClangJIT -j"$(nproc)"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR" "$OUT_DIR"
cmake --install "$BUILD_DIR" --prefix "$STAGE_DIR"

# Strip symbols to minimize archive download size
strip --strip-unneeded "$STAGE_DIR/Flow++" "$STAGE_DIR/libFlyClangJIT.so" || true
chmod +x "$STAGE_DIR/Flow++" "$STAGE_DIR/flow" "$STAGE_DIR/install.sh"

# Bundle runtime libclang.so beside Flow++ if present on host
for lc in /usr/lib/llvm-*/lib/libclang.so* /usr/lib/x86_64-linux-gnu/libclang-*.so*; do
  if [[ -f "$lc" ]]; then
    cp -L "$lc" "$STAGE_DIR/"
    strip --strip-unneeded "$STAGE_DIR/$(basename "$lc")" || true
    break
  fi
done

cp "$ROOT_DIR/LICENSE" "$ROOT_DIR/THIRD_PARTY_LICENSES.md" "$STAGE_DIR/" 2>/dev/null || true

tar -C "$(dirname "$STAGE_DIR")" -cJf "${OUT_ARCHIVE%.tar.gz}.tar.xz" "$(basename "$STAGE_DIR")" 2>/dev/null || true
tar -C "$(dirname "$STAGE_DIR")" -czf "$OUT_ARCHIVE" "$(basename "$STAGE_DIR")"

ls -lh "$OUT_ARCHIVE"
echo "[Flow++] Built Linux package: $OUT_ARCHIVE"
