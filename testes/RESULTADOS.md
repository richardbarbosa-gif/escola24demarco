# Resultado da bateria de testes (17/12/2026)

n8n 2.49.9 local, workflows idênticos aos de `n8n/workflows/` (só a infraestrutura foi trocada por mocks, veja `README.md`). Rodada final completa e limpa, do zero.

| Suíte | Relógio | Resultado |
|---|---|---|
| `fluxo` (fluxo principal, MCP, ferramentas, erros) | real | **23/24** |
| `followup` (cron real de 5 min) | real | **1/1** (8 verificações) |
| `recesso-23` | simulado em 23/12/2026 10:00 | **6/6** |
| `recesso-30` | simulado em 30/12/2026 18:00 | **3/3** |
| **Total** | | **33/34** |

A única falha (T13, `reset123`) é **um bug antigo** que já estava no export original do cliente. Não foi causado pelas mudanças de dezembro. A correção está proposta em `n8n/mudancas/2026-12-reset123.md` e foi validada aqui.

## As mudanças de dezembro

| Mudança | Cenários | Prova |
|---|---|---|
| **extendedTextMessage** (resposta citando mensagem, texto com link) | T02, T03, T11 | Antes era descartada sem aviso. Agora o LLM recebe o texto de `extendedTextMessage.text` e o lead recebe resposta. No anti-rajada, ela entra junto com as outras mensagens. |
| **MCP com senha (Bearer)** | T15, T16–T19, T23 | Sem token: HTTP 403. Token errado: HTTP 403. Token certo: HTTP 200. O agente, com a credencial, enxerga e usa as 3 tools (buscar, criar e deletar). |
| **Recesso** | T19, R-23, R-30 | Em 23/12 a busca oferece **23, 28 e 29/12** (o código antigo oferecia 24 e 26). Em 30/12 às 18h oferece **30/12 às 19:30, depois 04, 05 e 06/01**. A criação recusa 24, 26, 27 e 31/12 e 02/01, com a mensagem "escola estará fechada em dd/mm", e aceita 28/12 e 04/01. O prompt que chega ao modelo contém o bloco de recesso (T01). |
| **Grade fora do recesso (regressão)** | T16, T17, T18 | Todos os horários ficam dentro da grade, em slots de 30 min, com pelo menos 60 min de antecedência, e o conflito continua recusado. Teto de 8 opções, 3 por dia, igual ao original. |

## O que já funcionava e continua funcionando

| Cenário | |
|---|---|
| T01 Texto, lead novo: cria o lead, "digitando...", resposta em até 3 partes, marca `aguardando_resposta` | ok |
| T04 Lead existente: `message_count +1`, zera pausado; **outro lead da tabela não é tocado** | ok |
| T05 Áudio: transcrição (Gemini) e resposta sobre o texto transcrito | ok |
| T06 Mensagem do número da escola (`fromMe`): entra na memória como fala da IA, sem resposta e sem criar lead | ok |
| T07 Blocklist, T08 grupo, T09 imagem: ignorados | ok |
| T10 Contato `@lid`: telefone vem do `remoteJidAlt` e a resposta vai para o JID original | ok |
| T11 Anti-rajada: 3 mensagens em 4 s viram **1** chamada ao LLM | ok |
| T12 Tag `atendimento_humano`: IA em silêncio, mensagem guardada na memória | ok |
| T14 Raciocínio vazado: cai no reparo, e nada de tag chega ao lead | ok |
| T20 Escalar humano: tag no lead e aviso para o **número da equipe** (no teste, fictício) com motivo e telefone | ok |
| T21 MarcarVisita, T22 PausarAcompanhamento, T23 Deletar Evento | ok |
| T24 Supabase fora do ar: alerta "FALHA NO AGENTE" no Telegram, nada enviado ao lead | ok |
| F01 Follow-up: 10 min → toque 1; stage 1 + 3 h → toque 2; não cobra silêncio de 3 min, LID, pausado, atendimento humano nem mais de 72 h | ok |

## O que estes testes NÃO provam (só o teste ao vivo prova)

1. **Comportamento do modelo real** (Claude via OpenRouter). Aqui o "modelo" é roteirizado. Está provado que as ferramentas, o prompt e as recusas chegam certos ao agente, mas não que o Claude vai *redigir* bem a explicação do recesso. Teste ao vivo: "posso ir dia 26?".
2. **A correção da Evolution v2.3.8.** Ela só aparece com o WhatsApp conectado: depois do QR, conferir no log a ausência de `stream errored out ... class="status"` por 1 h ou mais.
3. **Google Calendar de verdade.** Os nós foram trocados por HTTP com o mesmo formato de resposta. O nó do Google em si não mudou em dezembro.
4. **RAG / Base de Conhecimento**, que não mudou e não foi exercitada.
5. Os testes usaram o n8n 2.49.9. Se a produção estiver em outra versão, o comportamento dos nós é o mesmo para os recursos usados, mas vale conferir a versão no rodapé do n8n.

## Observação sem impacto

*Marcar Aguardando* roda uma vez por parte da resposta (2 partes geram 2 updates iguais). É idempotente e já era assim. Não mexer.

## 18/12/2026: proposta "visita registrada" (`n8n/mudancas/2026-12-visita-registrada.md`)

Rodada com a mudança aplicada numa cópia local do *Atendente Oficial*. Depois, a cópia voltou à versão fiel à produção.

| Suíte | Resultado |
|---|---|
| `visita` (V01–V08: lead novo, sem visita, visita em UTC, visita com -03:00, visita passada, áudio, anti-rajada, cadeia real MarcarVisita → turno seguinte) | **8/8** |
| `fluxo` (regressão com a mudança) | **23/24**, idêntico à linha de base (só o T13 `reset123`, bug antigo) |

Prova que a informação certa chega ao modelo em todos os caminhos e que nada quebrou. Não prova que o modelo real obedece à regra: isso se valida ao vivo.

## 19/12/2026: proposta "trava no Checar Conflito" (`n8n/mudancas/2026-12-trava-checar-conflito.md`)

O ambiente local foi recriado do zero a partir do repositório (`preparar.py`), e a trava foi aplicada só na cópia do *Agenda Visitas*.

| Suíte | Resultado |
|---|---|
| `trava` (K01–K11: caso Alinne de ponta a ponta, telefone em formatos diferentes, com e sem o nono dígito, outra pessoa, bloqueio sem telefone, pedido sem telefone, sobreposição em outro início, dois eventos no slot, evento cancelado, números que não são telefone, outro horário livre) | **11/11** |
| `fluxo` (regressão com a trava) | **23/24**, idêntico à linha de base (só o T13 `reset123`, bug antigo) |
| `recesso-23` (relógio simulado) | **6/6**. A busca falhou na primeira rodada, logo depois do n8n subir, e passou ao repetir. Ela não passa pelos nós alterados. |

Achado do próprio teste: o K01 falhou na primeira rodada por um erro **do script de teste**, não da trava. A segunda chamada no mesmo teste não esperava a segunda resposta e "vazava" para o teste seguinte. Corrigido em `rodar-testes.js`. Pelas execuções no n8n, a trava já respondia certo nessa rodada.

## 19/12/2026: proposta "remarcação" (`n8n/mudancas/2026-12-remarcacao.md`, inclui a trava)

Cópia de teste gerada da proposta com `preparar.py <saida> <pasta>`. O *Apagar Antiga* vira DELETE no mock. O mock simula falha de exclusão (`naoApagar`).

| Suíte | Resultado |
|---|---|
| `remarcacao` (M01–M11) | **11/11** |
| `trava` com `REMARCACAO=1` | **11/11** (no K11, a visita antiga agora sai, como esperado) |
| `fluxo` | **23/24**, idêntico à linha de base (só o T13 `reset123`) |
| `recesso-23` / `recesso-30` | **6/6** / **3/3** |
