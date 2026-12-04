# Worker bitów BRD Studio dla RunPod Serverless (GPU 24 GB, np. RTX 4090 / L4).
FROM runpod/pytorch:2.8.0-py3.11-cuda12.8.1-cudnn-devel-ubuntu22.04
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git && rm -rf /var/lib/apt/lists/*
ARG ACE_COMMIT=ca1e85f
RUN git clone https://github.com/ACE-Step/ACE-Step-1.5.git /workspace/ace && cd /workspace/ace && git checkout ${ACE_COMMIT} \
 && pip install -q uv && (uv sync --frozen || uv sync) \
 && uv pip install --python .venv/bin/python runpod requests librosa demucs
ENV ACE_ROOT=/workspace/ace PATH=/workspace/ace/.venv/bin:$PATH
COPY handler.py /workspace/handler.py
# Wagi modeli pobierane przy pierwszym starcie (albo z wolumenu sieciowego zamontowanego w /workspace/ace/checkpoints).
CMD ["python", "-u", "/workspace/handler.py"]
