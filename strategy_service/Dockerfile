FROM python:3.11-slim

ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY strategy_service/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --retries 5 --timeout 60 --index-url "${PIP_INDEX_URL}" -r requirements.txt

COPY strategy ./strategy
COPY strategy_service ./strategy_service

USER 65532:65532
EXPOSE 8000
CMD ["uvicorn", "strategy_service.app:app", "--host", "0.0.0.0", "--port", "8000"]
