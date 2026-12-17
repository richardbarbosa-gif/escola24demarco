#!/usr/bin/env bash
# Sobe o n8n de teste. Uso: testes/iniciar-n8n.sh ["2026-12-23 10:00:00"]
# Com data, o relogio do n8n comeca nessa data (horario de Brasilia) e anda normalmente,
# para simular o recesso sem mexer em codigo.
set -euo pipefail
LOG=${N8N_LOG:-/tmp/n8n-teste.log}
export PATH=/opt/node24/bin:$PATH
export N8N_USER_FOLDER=/opt/n8n-test/data
export N8N_PORT=5678 N8N_LISTEN_ADDRESS=127.0.0.1 WEBHOOK_URL=http://localhost:5678/
export GENERIC_TIMEZONE=America/Sao_Paulo TZ=America/Sao_Paulo
export N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false
export N8N_TEMPLATES_ENABLED=false N8N_SECURE_COOKIE=false N8N_LOG_LEVEL=info
if [ -n "${1:-}" ]; then
  # Relogio simulado: desloca Date/Date.now no processo principal E no task runner
  # (que roda os Code nodes). O runner so herda NODE_OPTIONS via MAX_OLD_SPACE_SIZE.
  ALVO_MS=$(date -d "$1 -03:00" +%s%3N); BASE_MS=$(date +%s%3N)
  cat > /tmp/relogio-falso.js <<JS
const D = ${ALVO_MS} - ${BASE_MS}; const R = Date;
class F extends R { constructor(...a) { if (a.length === 0) super(R.now() + D); else super(...a); } static now() { return R.now() + D; } }
globalThis.Date = F;
JS
  export NODE_OPTIONS="--require /tmp/relogio-falso.js"
  export N8N_RUNNERS_MAX_OLD_SPACE_SIZE="2048 --require /tmp/relogio-falso.js"
fi
nohup /opt/n8n-test/node_modules/.bin/n8n start > "$LOG" 2>&1 &
echo $! > /tmp/n8n-teste.pid
for i in $(seq 1 90); do
  curl -sf http://localhost:5678/healthz >/dev/null 2>&1 && { echo "n8n no ar (pid $(cat /tmp/n8n-teste.pid))"; exit 0; }
  sleep 2
done
echo "n8n nao subiu; veja $LOG"; tail -30 "$LOG"; exit 1
