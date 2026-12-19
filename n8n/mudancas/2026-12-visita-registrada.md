# Proposta: Ana "esquece" que já agendou e queima horário (visita registrada no prompt)

**Status:** **APLICADO em 18/12/2026**, com aprovação. Conferido no export do dia 19/12: só o prompt mudou e o texto é idêntico ao testado. Em produção foi colado em um bloco único logo abaixo de `Telefone:` (linha + regra), o que é equivalente às duas inserções descritas abaixo. Complemento no código: `2026-12-trava-checar-conflito.md`.
**Achado em:** 18/12/2026, a partir de uma conversa real (lead Alinne, 17/12, 22:50–22:53).

## O que aconteceu (evidência)

| Hora | Quem | Mensagem |
|---|---|---|
| 22:50 | Ana | ✅ Agendamento realizado! … 19/12 às 10:00 |
| 22:51 | Ana | compromisso de comparecimento (sábado às 10:00) |
| 22:51 | Lead | "Combinado eu agradeço" |
| 22:52 | Ana | "Preciso te corrigir. **Eu te passei o resumo antes de o sistema confirmar**, e o horário das 10:00 de sábado **acabou de ser ocupado**." |
| 22:52 | Ana | oferece 8:30 ou 10:30 |
| 22:53 | Ana | ✅ Agendamento realizado! … 19/12 às 10:30 |

## Causa raiz

1. **A memória do agente guarda só o texto da conversa, não as chamadas de ferramenta.** No turno seguinte, a Ana vê o resumo que ela mesma mandou, mas não vê o `CriarVisita` que o sustentou.
2. O prompt é rígido ("só mande o resumo depois do CriarVisita confirmar"). Sem o rastro da ferramenta, ela conclui que **quebrou a regra** e tenta "corrigir": chama `CriarVisita` de novo para 10:00.
3. O *Checar Conflito* (Agenda Visitas) encontra **a visita da própria Alinne** e responde "Esse horario acabou de ser ocupado", que é a frase exata que ela repetiu ao lead.
4. Ela oferece outro horário e agenda 10:30. **Resultado: dois eventos para a mesma pessoa (10:00 órfão e 10:30)**, um horário queimado e um lead confuso.

Não é concorrência entre execuções: as mensagens são sequenciais. Também não foi causado pelas mudanças de dezembro, porque o *Checar Conflito* não foi alterado. O problema já existia. Provavelmente aparece mais agora porque, sem o atraso da Evolution, os leads respondem na hora, logo depois do resumo.

## Correção (só texto no prompt do *AI Agent*, nenhuma lógica nova)

O cadastro já tem a verdade: o `MarcarVisita` grava `visit_at`, e o *Buscar Leads* já lê esse campo em toda mensagem. A correção só **mostra esse campo para a Ana** e diz o que fazer com ele.

No n8n: *Atendente Oficial* → nó **AI Agent** → *System Message*.

### 1. Uma linha nova no CONTEXTO DINÂMICO

Logo **abaixo** da linha `Telefone: {{ $('Merge').item.json.phone }}`, colar:

```
Visita registrada no sistema: {{ $('Buscar Leads').item.json.visit_at ? DateTime.fromISO(String($('Buscar Leads').item.json.visit_at)).setZone('America/Sao_Paulo').setLocale('pt-BR').toFormat("cccc, dd/LL/yyyy 'às' HH:mm") + (DateTime.fromISO(String($('Buscar Leads').item.json.visit_at)) < $now ? ' (essa data já passou)' : '') : 'nenhuma' }}
```

### 2. Um bloco novo

Logo **acima** da linha `=== RECESSO DE FIM DE ANO (2026/2027) ===`, colar (com uma linha em branco depois):

```
=== VISITA JÁ REGISTRADA (regra inquebrável) ===
O campo "Visita registrada no sistema" acima vem do cadastro da pessoa e é a verdade, mesmo que o histórico da conversa não mostre a chamada da ferramenta (o histórico guarda só as mensagens, não as ferramentas).
- Se ele mostra uma data que ainda não passou, a visita JÁ FOI criada e confirmada pelo CriarVisita. O resumo que você enviou é verdadeiro. Nunca diga que mandou o resumo antes de confirmar, nunca "corrija" o agendamento e nunca chame CriarVisita de novo para esse horário.
- Só chame CriarVisita outra vez se a pessoa pedir, com todas as letras, para mudar o dia ou o horário.
- Se o CriarVisita disser que o horário "acabou de ser ocupado" e for exatamente o horário já registrado para esta pessoa, quem ocupou foi ela mesma: a visita está mantida e você não oferece outros horários.
```

Salvar e publicar.

## Validação (ambiente de teste, `testes/rodar-testes.js visita`)

| Cenário | Linha que a Ana recebe |
|---|---|
| Lead novo, sem cadastro | `nenhuma` |
| Lead sem visita | `nenhuma` |
| Visita futura gravada em UTC (formato do Supabase) | `terça-feira, 05/01/2027 às 10:30` (horário de Brasília) |
| Visita gravada com `-03:00` (formato do MarcarVisita) | idem |
| Visita antiga | `… às 10:00 (essa data já passou)`, então ela pode agendar de novo |
| Áudio e anti-rajada | linha correta nos dois ramos |
| **Cadeia real**: MarcarVisita num turno, mensagem no seguinte | turno 1 `nenhuma` → turno 2 mostra a visita |

Bateria completa de regressão com a mudança aplicada: veja `testes/RESULTADOS.md`.

**O que o teste não prova:** o modelo real obedecer à regra. O que está provado é que a informação certa chega a ele em todos os caminhos. Validar ao vivo: agendar e responder "combinado, obrigado". Ela tem que agradecer e **não** remarcar.

## Limite conhecido (não resolvido aqui)

**Remarcação de verdade** ("quero mudar para segunda"): o prompt manda usar `DeletarEvento` no evento antigo, mas a Ana **não tem o ID do evento** em turnos seguintes, pelo mesmo motivo da memória. Hoje, uma remarcação tende a criar o evento novo e deixar o antigo órfão na agenda. Fica como pendência (CLAUDE.md, seção 6).

## Conter o estrago agora

- No Google Agenda, apagar o evento das **10:00 de 19/12** da Alinne. Ela vem às 10:30.
- Procurar outros leads com **dois eventos** desde 17/12 e apagar os órfãos. No Supabase, `visit_at` mostra o horário que vale para cada lead.
