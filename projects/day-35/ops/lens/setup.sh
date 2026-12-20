#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export LENS_DIR="$PWD/.data/lens"
mkdir -p "$LENS_DIR"
if ! cmp -s ops/lens/package-lock.json "$LENS_DIR/package-lock.json" || ! (cd "$LENS_DIR" && node -e "require('onnxruntime-node')" >/dev/null 2>&1); then
  cp ops/lens/package*.json "$LENS_DIR/"
  (cd "$LENS_DIR" && npm ci --ignore-scripts --no-audit --no-fund)
fi
if [[ ! -s "$LENS_DIR/clip.onnx" ]]; then
  cached="$HOME/Projects/travel-lens-research/.clip/vision_model_quantized.onnx"
  if [[ -s "$cached" ]]; then
    cp "$cached" "$LENS_DIR/clip.onnx"
  else
    curl -fSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 600 -o "$LENS_DIR/clip.part" 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx?download=true'
    mv "$LENS_DIR/clip.part" "$LENS_DIR/clip.onnx"
  fi
fi
cd apps/api
node --import tsx src/build-index.mts
