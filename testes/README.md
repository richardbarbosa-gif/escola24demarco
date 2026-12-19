# Ambiente de teste local (sem Evolution, sem WhatsApp, sem custo)

Roda os **workflows reais** (os mesmos JSON de `n8n/workflows/`) num n8n local, com todos os serviços externos simulados. Nenhuma mensagem sai para o WhatsApp, nenhum token de OpenRouter é gasto e nada encosta no Supabase, na agenda ou no Telegram do cliente.

## O que é real e o que é simulado

| Peça | No teste |
|---|---|
| n8n | **real**, versão 2.49.9, com os 9 workflows publicados (o RAG fica de fora porque depende do Google Drive) |
| Lógica dos workflows (nós, expressões, Code nodes, switches, filtros, buffer, MCP com Bearer, sub-workflows, Error Workflow) | **real**, sem alteração |
| Postgres (memória do chat) e Redis (buffer anti-rajada) | **reais**, locais |
| Evolution API, Supabase, OpenRouter, Gemini, Google Calendar, Telegram | **mock** (`mock-server.js`), que grava tudo o que recebe |
| LLM | **roteirizado**: o texto do teste manda o "modelo" chamar uma ferramenta (`[[TOOL:Nome {...}]]`) ou vazar raciocínio (`[[THINK]]`). Assim cada ferramenta é exercitada de forma determinística. |

### Únicas adaptações feitas nas cópias de teste (`preparar.py`)

Todas são de infraestrutura, nenhuma é de lógica:

- placeholders `REDACTED-*` trocados por paths locais;
- endpoint do MCP trocado por `localhost`;
- os 3 nós Google Calendar do *Agenda Visitas* e o *Deletar Evento* trocados por HTTP Request para o mock, porque o OAuth do Google não roda offline. Nome, posição e `alwaysOutputData` continuam iguais, e o formato devolvido é o mesmo da API do Google;
- blocklist e número da equipe recebem números fictícios com DDD 00 (não existe telefone real com DDD 00).

## Como rodar

```bash
python3 -I testes/preparar.py /tmp/teste-n8n            # gera cópias + credenciais falsas
node testes/mock-server.js &                            # mocks na porta 9000
n8n import:credentials --input=/tmp/teste-n8n/credenciais.json
n8n import:workflow --separate --input=/tmp/teste-n8n/workflows
n8n publish:workflow --id=<cada id, menos o RAG>
testes/iniciar-n8n.sh                                   # relógio real
node testes/rodar-testes.js fluxo                       # 24 cenários
node testes/rodar-testes.js followup                    # espera o cron (até 6 min)
node testes/rodar-testes.js visita                      # proposta "visita registrada" (prompt)
node testes/rodar-testes.js trava                       # proposta "trava no Checar Conflito"
node testes/rodar-testes.js remarcacao                  # proposta "remarcacao" (REMARCACAO=1 na suíte trava)
testes/iniciar-n8n.sh "2026-12-23 10:00:00"             # relógio simulado
node testes/rodar-testes.js recesso-23
testes/iniciar-n8n.sh "2026-12-30 18:00:00"
node testes/rodar-testes.js recesso-30
```

Requisitos: Node 24 (o n8n 2.x exige), Postgres e Redis locais. `SO="T13"` roda um cenário só.

**Atenção ao relógio simulado:** ele empurra o próximo disparo do agendador (tabela `scheduled_job`) para a data simulada. Antes de voltar ao relógio real, rode `update scheduled_job set nextRunAt = <agora>` no SQLite do n8n de teste, ou o follow-up não dispara.

Resultado da última rodada: `RESULTADOS.md`.
