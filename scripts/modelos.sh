#!/bin/sh
# Baja el modelo de la búsqueda por significado a data/modelos/, que Caddy
# sirve en /models/ (ver docker-compose.yml). La web y la app de Android lo
# piden aquí primero y a Hugging Face solo si esto no responde. Se corre UNA
# vez en el servidor, desde la raíz del proyecto:
#   sh scripts/modelos.sh
# Es idempotente: lo que ya está no se vuelve a bajar.
set -eu
HF=https://huggingface.co/Xenova/multilingual-e5-small/resolve/main
DEST=data/modelos/multilingual-e5-small
mkdir -p "$DEST/onnx"
for f in tokenizer.json onnx/model_quantized.onnx; do
  if [ -s "$DEST/$f" ]; then echo "ya está: $f"; continue; fi
  echo "bajando $f…"
  curl -fL --retry 3 -o "$DEST/$f.part" "$HF/$f"
  mv "$DEST/$f.part" "$DEST/$f"
done
ls -la "$DEST" "$DEST/onnx"
