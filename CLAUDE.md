# CLAUDE.md: Agente de IA do Colégio 24 de Março

Contexto permanente do projeto. Leia inteiro antes de mexer em qualquer coisa.

## 1. O que é

Agente de pré-atendimento no WhatsApp do **Colégio 24 de Março**, escola técnica da área da saúde em Santo Amaro, São Paulo. A persona é a **"Ana Beatriz"**, consultora comercial. Ela recebe os leads (a maioria vem de anúncio Meta, *click-to-WhatsApp*), qualifica, apresenta o valor (o argumento central é a **empregabilidade**) e **agenda a visita presencial** no Google Calendar da escola. Ela também remarca e cancela visitas, transcreve áudio, escala para um humano e faz follow-up automático.

O agente não fecha matrícula e não passa valores. Isso acontece na visita.

O agente está em produção há meses, nos workflows da nuvem n8n. **Este repositório é backup e documentação. A fonte da verdade é o n8n.**

## 2. Regras de ouro (do dono do projeto)

1. **Não alterar lógica do n8n sem avisar e ter aprovação explícita.** O fluxo funciona. Mudança nova é proposta antes, nunca aplicada direto.
2. **O cliente é extremamente sensível a custo.** Supabase no plano gratuito (por isso existe o *Keep Alive*), Evolution API não oficial (sem WhatsApp Cloud API paga) e VPS Hostinger. Não propor "migra pra X pago" como solução padrão.
3. **Correção mínima e cirúrgica.** Primeiro achar a causa raiz com evidência (log, execução). Depois mexer no menor ponto possível.
4. **Este repositório é PÚBLICO.** Nunca commitar `pinData`, apikey, telefone de lead, path de webhook ou do MCP, nem token. Rode o sanitizador (seção 8) antes de subir um export novo.

## 3. Arquitetura

```
Lead (WhatsApp) ──► Evolution API v2.3.8 (Hostinger VPS, Docker Manager)
                         │  webhook messages.upsert
                         ▼
                n8n (n8n.escola24demarco.tech)
                 ├─ 01 Atendente Oficial  (fluxo principal)
                 │    ├─ Redis: buffer anti-rajada (10 s)
                 │    ├─ Postgres: memória do chat (n8n_chat_histories, janela 10)
                 │    ├─ Supabase: tabela leads + vector store "documents" (RAG)
                 │    ├─ OpenRouter: anthropic/claude-sonnet-5.5 (agente)
                 │    │              anthropic/claude-sonnet-4.6 (reparo de resposta)
                 │    ├─ Gemini 2.5 Flash: transcrição de áudio
                 │    └─ Gemini Embeddings: busca na base de conhecimento
                 ├─ 02 MCP Tools ──► 03 Agenda Visitas ──► Google Calendar
                 └─ 07 Follow-up (cron 5 min) ──► Evolution
```

- **Instância Evolution:** `Agente de IA - N8N - 24 de Março` (o nome é usado literalmente nos nós Evolution do n8n; se mudar, quebra).
- **Endereço da Evolution (ARMADILHA):** o compose publica a porta como `ports: - "8080"`, sem porta fixa no host. Por isso o Docker sorteia uma porta alta a **cada redeploy** (ex.: `IP:32669` virou `IP:32770` em 17/12/2026). Qualquer coisa apontada para `IP:porta` quebra no próximo redeploy. O endereço estável é o domínio HTTPS do Traefik (`https://${COMPOSE_PROJECT_NAME}.${TRAEFIK_HOST}`, o mesmo do `SERVER_URL`), que não muda.
- **Compose da Evolution:** `evolution/docker-compose.yml`. É colado no Docker Manager da Hostinger. As variáveis `${API_KEY}`, `${POSTGRES_PASSWORD}`, `${COMPOSE_PROJECT_NAME}` e `${TRAEFIK_HOST}` ficam no painel e não vão no arquivo.
- **Erros:** todos os workflows apontam para o *Monitor de Erros*, que alerta no Telegram.

## 4. Workflows (`n8n/workflows/`)

| Arquivo | Nome no n8n | O que faz |
|---|---|---|
| `01-atendente-oficial.json` | Atendente Oficial | Webhook da Evolution → normaliza → filtra → cria/atualiza lead → texto ou áudio → buffer Redis → AI Agent → sanitiza → quebra em até 3 mensagens → "digitando" → envia → marca `aguardando_resposta`. |
| `02-mcp-tools.json` | MCP Tools | Servidor MCP (protegido por Bearer Auth) com as tools `BuscarHorariosDisponiveis`, `CriarVisita` e `Deletar Evento`. É consumido pelo nó *Gerenciar Agendamento* do agente, que usa a mesma credencial. |
| `03-agenda-visitas.json` | Agenda Visitas | Única fonte de horário válido. Monta a grade (seg a sex 08:00–19:30, sáb 08:30–11:30, dom fechado), slot de 30 min, antecedência de 60 min, horizonte de 3 dias para busca e 30 dias para criar. Valida conflito e cria o evento. |
| `04-marcar-visita.json` | MarcarVisita | Grava `visit_at` e `status=visita_agendada` no lead. |
| `05-pausar-acompanhamento.json` | Pausar Acompanhamento | `followup_pausado=true` quando o lead diz que vai pensar. |
| `06-atendimento-humano.json` | Atendimento Humano | Põe a tag `atendimento_humano` (o agente para de responder) e avisa a equipe no WhatsApp. |
| `07-followup-cade-voce.json` | Follow-up Cadê Você | A cada 5 min: toque 1 com 8 min de silêncio, toque 2 com 2 h. Não cobra depois de 72 h, no máximo 10 por rodada e só para telefones `^55\d{10,11}$`. |
| `08-rag-base-conhecimento.json` | Agente de IA - RAG | Pasta do Google Drive → divide por `# ` → embeddings Gemini → Supabase `documents`. Atualizar o arquivo no Drive reindexa a base. |
| `09-monitor-de-erros.json` | Monitor de Erros | Error Trigger → Telegram. |
| `10-keep-alive-supabase.json` | Keep Alive Supabase | Insere uma linha em `heartbeat` todo dia às 03 h, para o Supabase free não pausar. |

### Detalhes do Atendente Oficial que costumam importar

- **Normalização (nó `Dados`):** `phone` vem de `remoteJidAlt` quando o `remoteJid` é `@lid`. `wpp_id` mantém o JID original e é usado no envio.
- **Texto da mensagem:** `message.conversation`, com fallback para `message.extendedTextMessage.text`. O switch *Tipo Mensagem* tem 3 saídas: `conversation` (0) e `extendedTextMessage` (2) vão para *Mensagem de texto*; `audioMessage` (1) vai para a transcrição.
- **Filtro:** `from_me=false`, fora da blocklist, JID `@s.whatsapp.net` ou `@lid`, `messageType` em `conversation | extendedTextMessage | audioMessage`.
- **Mensagens enviadas pelo número da escola** (`fromMe=true`) entram na memória como fala da IA. Isso permite que o humano assuma a conversa sem a IA perder o contexto.
- **`reset123`** enviado pelo lead apaga a memória daquela sessão (uso de teste).
- **Anti-rajada:** empilha em `"{phone}_buffer"` no Redis, espera 10 s e só responde se a última mensagem não mudou.
- **Sanitização da saída:** remove tags de raciocínio e markdown. Se não sobra nada utilizável, cai no ramo *Reparar Resposta*. Se ainda assim falhar, envia a frase de fallback.

### Supabase: tabela `leads` (campos usados pelos fluxos)

`id, phone, name, status, message_count, last_interaction, created_at, tags[], aguardando_resposta, ultima_resposta_ana, followup_stage, followup_pausado, visit_at`.
Outras tabelas: `documents` (vector store, função `match_documents`), `heartbeat`. A memória do chat fica em `n8n_chat_histories` (credencial Postgres).

## 5. Histórico de incidentes

### Dezembro de 2026: agente "travando", respostas atrasadas por horas ou dias, leads de tráfego pago sem resposta

**Causa raiz (comprovada no log):** bug da Evolution **v2.3.7**. O WhatsApp passou a enviar stanzas `<status>` (status dos contatos) que o Baileys não confirmava. O servidor do WhatsApp derrubava o socket a cada **~50 minutos, cravados**:

```
02:35:31  "stream errored out"  reasonNode: ack class="status"
03:25:31  idem  →  reconecta  →  CONNECTED TO WHATSAPP
04:15:32  idem
05:05:32  idem ... (o padrão se repete o dia inteiro)
```

Efeito descrito no release oficial: a instância continua *open*, **consegue enviar, mas para de receber ou recebe horas depois**. A cada queda as sessões Signal eram recriadas (`Closing session: SessionEntry`), o que explica as mensagens "quebradas" ou com "Aguardando mensagem" do lado do lead. O lead de anúncio sofre mais porque é contato novo, sem sessão Signal estabelecida.

**Correção:** upgrade para **`evoapicloud/evolution-api:v2.3.8`** (release *Latest* de 23/11/2026, "Baileys Status Stanzas"). É só patch: **sem migração de banco e sem variável nova**.

**Também removido:** `CONFIG_SESSION_PHONE_VERSION`. A variável foi descontinuada na v2.3.1 e é ignorada. O próprio log mostra a versão real sendo buscada ao vivo (`Baileys version: 2.3000.10576xxxxx`), diferente da fixada no compose (`2.3000.1030415680`). Mantê-la só dava a falsa impressão de que a versão estava travada.

**Não foi para a v2.4.0:** ainda é *release candidate* (rc2), fora do `main`, e exige **ativação de licença**. Sem a licença, todos os endpoints respondem `503 LICENSE_REQUIRED`. Não usar em produção sem avaliar.

### 17/12/2026: depois do upgrade, o agente recebia mas não respondia

**Sintoma:** primeiro lead depois da reconexão (anúncio, 17:31) chegou na Evolution em tempo real, mas ficou sem resposta.

**Causa raiz:** a credencial *Evolution API* do n8n apontava para `IP:porta` da VPS. O redeploy da v2.3.8 recriou o container e o Docker sorteou outra porta (`32669` → `32770`), porque o compose não fixa a porta do host. O n8n recebia (o webhook vai da Evolution para o domínio do n8n, que não mudou), mas falhava ao **enviar**.

**Correção aplicada:** credencial atualizada com o endereço novo. O agente voltou a responder os leads novos. O lead das 17:31 (anterior à correção) ficou para resposta manual pelo celular da escola.

**Como reprocessar um lead que ficou sem resposta:** n8n → *Executions* → execução com erro → setinha laranja → **"Retry with currently saved workflow"**. Recomeça do nó que falhou e envia a resposta que a IA já tinha gerado: não chama a IA de novo, não gasta OpenRouter e não duplica a memória. **Evitar o *Debug in editor*** para isso: ele roda o fluxo inteiro de novo e deixa os dados do lead fixados (pin) no Webhook (desafixar e salvar depois).

**Como diagnosticar rápido da próxima vez:** se a Evolution loga a mensagem recebida e não há erro de webhook, o problema está no n8n. A tela *Activity* da OpenRouter separa os casos: se houve chamada à IA, a falha é no envio (credencial Evolution); se não houve chamada, a falha é antes (workflow não publicado, Supabase ou webhook).

### Procedimento de upgrade da Evolution (Hostinger Docker Manager)

1. Docker Manager → projeto da Evolution → editar o compose → colar `evolution/docker-compose.yml` → redeploy. Os volumes `postgres_data`, `redis_data` e `evolution_instances` são preservados.
2. Conferir no log: `v2.3.8` no cabeçalho das linhas e **ausência** de `stream errored out ... class="status"` depois de 1 h ou mais.
3. Se a instância estiver em LOGOUT (foi o caso em 07/12/2026, desconectada de propósito), gerar o QR e escanear.
4. Conferir na instância: webhook apontando para o n8n, evento `MESSAGES_UPSERT` e **"Webhook Base64" ligado** (o fluxo de áudio depende disso).
5. **Conferir a credencial *Evolution API* no n8n** (Server URL e apikey). Se ela usa `IP:porta`, a porta **mudou** no redeploy (veja o incidente de 17/12/2026). Atualizar e salvar.
6. Teste com um número fora da blocklist: texto, áudio e uma resposta citando mensagem (item 1 da seção 6).
7. Só então republicar **todos** os workflows do n8n, inclusive o *Keep Alive* (o Supabase free pausa com 7 dias sem atividade).

## 6. Pendências conhecidas (itens riscados já foram aplicados)

1. ~~`extendedTextMessage` descartada sem aviso.~~ **APLICADO em dez/2026, com aprovação.** No `Dados`, `message = conversation ?? extendedTextMessage?.text ?? ''`. No switch *Tipo Mensagem*, regra 3 (`extendedTextMessage`) → saída 2 → *Mensagem de texto*. Antes disso, respostas citando mensagem, textos com link e parte das mensagens do WhatsApp Web ficavam sem resposta.
2. ~~MCP sem autenticação.~~ **APLICADO em dez/2026:** Bearer Auth no *MCP - Gerenciar Agendamento* (MCP Tools) e no *Gerenciar Agendamento* (Atendente Oficial), os dois com a credencial `MCP Agenda 24 de Março` (tipo Bearer Auth). O path não mudou. Teste: abrir a URL de produção no navegador retorna *"Authorization data is wrong!"*, que é o esperado. Se trocar o token, trocar na credencial, que vale para os dois lados.
   **Ainda pendente: Webhook do Atendente sem autenticação.** Quem tiver a URL pode injetar mensagens falsas (gasta OpenRouter e envia WhatsApp pelo número da escola). Fazer junto com a reconexão da Evolution: Header Auth no Webhook e o mesmo header configurado no webhook da instância.
3. **O repositório é público.** O ideal é deixá-lo privado. Enquanto for público, só sobe export sanitizado.
4. Na descrição da tool `MarcarVisita` está escrito "ferramenta CriarEventos", mas o nome real é `CriarVisita`. O prompt do agente já usa o nome certo, então o impacto é baixo.
5. `redis:latest` no compose pode pular de versão major num redeploy. Fixar a versão em uma futura manutenção.
6. ~~Recesso/feriados.~~ A grade de horários não conhecia dias fechados. A mudança está em `n8n/mudancas/2026-12-recesso-fim-de-ano.md`: lista `DIAS_FECHADOS` nos nós *Janela Da Busca* e *Validar Visita* + bloco no prompt. **APLICADO em 17/12/2026** (conferido no export). Para feriados futuros, editar a lista **nos dois nós** e o bloco do prompt; as datas passadas podem ficar na lista sem problema.
7. **Armadilha no Google Calendar:** *Montar Horários* e *Checar Conflito* bloqueiam o dia inteiro quando há evento de dia inteiro, mas leem só o `start.date`. Um evento de dia inteiro **de vários dias** (ex.: "Férias 24 a 27/12") bloqueia **só o primeiro dia**. Por isso, não confiar na agenda para recesso: usar `DIAS_FECHADOS`. Se o cliente quiser marcar folgas pela agenda, criar um evento por dia, ou corrigir o código para respeitar `end.date`.
8. O toque 2 do follow-up diz "é só chegar na secretaria". Se ele sair durante o recesso, o lead pode ir à escola fechada. Impacto baixo, porque o follow-up só cobra até 72 h depois da última mensagem da Ana.
9. **`reset123` não funciona (bug antigo, achado nos testes de 17/12/2026).** O nó *Deletar Memórias* tem uma condição WHERE vazia e a coluna escrita como `=session_id ` (com espaço). O Postgres recusa (`Invalid sql name: ""`), a memória não é apagada e o Monitor de Erros dispara alerta. A correção proposta está em `n8n/mudancas/2026-12-reset123.md`, **aguardando aprovação**. Foi validada no ambiente de teste.

10. **Credencial Evolution em `IP:porta`: DECIDIDO MANTER (17/12/2026, decisão do dono).** Consequência aceita: **a cada redeploy da Evolution, atualizar a porta na credencial** (passo 5 do procedimento de upgrade). Não repropor sem fato novo. Fica registrado o que a troca resolveria: Apontar a credencial para o domínio HTTPS do Traefik em vez de `IP:porta`: (a) não quebra mais em redeploy; (b) a apikey deixa de trafegar em **HTTP aberto** pela internet. Mudança só na credencial, sem lógica e sem custo. Depois de validado, dá para avaliar remover a publicação da porta no compose (`ports`), o que reduz a superfície exposta.

11. **A Ana "esquece" que já agendou e queima horário (achado em 18/12/2026, conversa real).** A memória guarda só texto, não as chamadas de ferramenta. Depois do resumo, a Ana acha que mandou o resumo "antes de confirmar", chama `CriarVisita` de novo, o *Checar Conflito* acusa a visita **da própria pessoa** ("acabou de ser ocupado"), ela "corrige" e agenda outro horário, deixando dois eventos para o mesmo lead. Correção no prompt (mostrar o `visit_at` do cadastro e uma regra) em `n8n/mudancas/2026-12-visita-registrada.md`: **APLICADO em 18/12/2026** (conferido no export de 19/12). Como o prompt é instrução para uma IA e não garante 100%, há uma trava proposta no código (item 13).
12. ~~Remarcação deixa evento órfão.~~ **APLICADO em 19/12/2026** (workflow inteiro colado + 1 linha no prompt; conferido no export: idêntico ao testado). O prompt manda usar `DeletarEvento` no evento antigo, mas a Ana não tem o ID do evento em turnos seguintes (mesmo motivo do item 11). Uma remarcação real tende a criar o novo e não apagar o antigo. Correção proposta e testada em `n8n/mudancas/2026-12-remarcacao.md` (inclui a trava do item 13): ao criar uma visita, o workflow apaga as outras visitas futuras da mesma pessoa (pelo telefone; só título "Visita…"; cria primeiro e apaga depois). Arquivo pronto para colar: `n8n/mudancas/2026-12-remarcacao-agenda-visitas.json`. Mais 1 linha no prompt. Cancelamento sem remarcar continua sem ID.
13. ~~Trava no *Checar Conflito*.~~ **APLICADO em 19/12/2026**, junto com o item 12. O nó devolvia "acabou de ser ocupado, ofereça outros" até quando o evento era **da própria pessoa**, e foi isso que levou a Ana a remarcar no caso do item 11. A trava reconhece a mesma pessoa pelo telefone na descrição do evento (8 últimos dígitos), no mesmo horário, e responde "já estava agendada, mantenha", sem criar evento. Na dúvida, não age. São 2 nós Code (*Checar Conflito* e *Resposta Erro*) e nenhuma ligação nova. Proposta em `n8n/mudancas/2026-12-trava-checar-conflito.md`. Validada no ambiente de teste (11/11; regressão igual à linha de base). Conferido em 19/12: as visitas na agenda trazem o telefone na descrição. Se aplicar a remarcação (item 12), ela já inclui a trava.

## Ambiente de teste (`testes/`)

Roda os workflows reais num n8n local, com Evolution, Supabase, OpenRouter, Gemini, Google Calendar e Telegram simulados (`testes/mock-server.js`). Postgres e Redis são reais. Não envia nada para o WhatsApp e não gasta nada. Como montar e rodar: `testes/README.md`. Resultado da última rodada: `testes/RESULTADOS.md`. **Rodar antes de propor qualquer mudança nova no n8n.**

## 7. Credenciais (somente referências, os valores ficam no n8n e na Hostinger)

Evolution API, Supabase, Postgres (memória), Redis, OpenRouter, Google Gemini (PaLM), Google Calendar, Google Drive, Telegram, Bearer Auth `MCP Agenda 24 de Março` (token do MCP).

## 8. Como atualizar este backup

1. No n8n: exportar os workflows (Download JSON).
2. Sanitizar: remover `pinData` e trocar telefones `55…` por `55XXXXXXXXXXX`. Trocar o path do webhook do Atendente por `REDACTED-WEBHOOK-PATH`, o path do MCP Trigger por `REDACTED-MCP-PATH` e o chatId do Telegram por `REDACTED-TELEGRAM-CHAT-ID`.
3. Antes do commit: `grep -rE "apikey|55[0-9]{10,11}" n8n/` não pode encontrar nada sensível.
4. **Para reimportar**, os placeholders `REDACTED-*` precisam ser trocados pelos valores reais. Os paths reais ficam nos workflows publicados no n8n e no webhook configurado na instância Evolution.
