# R8 va encendido en la beta: menos código que cargar es arranque más rápido.
# Compose y kotlinx traen sus propias reglas; aquí solo lo que la app necesite
# de verdad, con su porqué al lado.

# ONNX Runtime: su código nativo llama a clases y campos Java por nombre (JNI);
# R8 no lo ve y los quitaría o renombraría.
-keep class ai.onnxruntime.** { *; }
