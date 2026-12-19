# Proposta: trava no *Checar Conflito* (a mesma pessoa no mesmo horário não vira "ocupado")

**Status:** **APLICADO em 19/12/2026**, dentro de `2026-12-remarcacao.md`. Validada no ambiente de teste (11/11 e regressão sem mudança).
**Complementa:** `2026-12-visita-registrada.md` (correção no prompt, aplicada em 18/12/2026).

## Por que o prompt sozinho não basta

A correção do prompt dá à Ana a informação que faltava (a visita registrada no cadastro). Mas continua sendo **instrução para uma IA**: ela obedece quase sempre, não sempre. No caso da Alinne, o que transformou o erro da Ana em **dois eventos** foi a resposta do *Checar Conflito*: "Esse horario acabou de ser ocupado. Chame BuscarHorariosDisponiveis e ofereca duas opcoes novas". Ou seja, **a própria ferramenta mandava ela remarcar** quando o horário estava ocupado pela própria pessoa.

A trava corta isso no código: se a Ana chamar `CriarVisita` de novo para o horário que a pessoa **já tem**, a ferramenta responde "já estava agendada, mantenha", e não cria nada.

## Como a trava reconhece "a mesma pessoa"

Pelo **telefone**. O `CriarVisita` manda na descrição "Nome, telefone, curso e periodo", e essa descrição vai para o evento na agenda. A trava compara os **8 últimos dígitos** de qualquer número com cara de telefone (10 a 13 dígitos) na descrição e no título, dos dois lados. Assim casa `5500987654321`, `(00) 98765-4321` e `00 8765-4321` (com ou sem o nono dígito).

Regras, todas cobertas por teste:

| Situação no horário pedido | Antes | Com a trava |
|---|---|---|
| Evento **da mesma pessoa**, começando **no mesmo horário** | "ocupado", oferece outros | **ok, `ja_existia`**, não cria evento, manda manter |
| Evento de **outra pessoa** | "ocupado" | "ocupado" (igual) |
| Evento **sem telefone** (bloqueio manual da equipe) | "ocupado" | "ocupado" (igual) |
| Pedido **sem telefone** na descrição | "ocupado" | "ocupado" (igual: sem telefone a trava não age) |
| Evento da mesma pessoa que **começa em outro horário** e sobrepõe | "ocupado" | "ocupado" (igual) |
| Evento da mesma pessoa **cancelado** | cria | cria (igual) |
| Mesma pessoa pedindo **outro horário livre** | cria | cria (igual; ver limite abaixo) |
| Horário vazio | cria | cria (igual) |

**Princípio de segurança:** na dúvida, a trava não age, e o nó se comporta exatamente como antes. Ela nunca libera um horário ocupado por outra pessoa e nunca cria evento.

## A mudança (2 nós Code, mesmo workflow, nenhuma ligação nova)

No n8n: workflow **24 de março - Agenda Visitas**.

### Nó 1: **Checar Conflito**

Abrir o nó, apagar todo o código e colar:

```javascript
// === Checar Conflito ===
// Impede duas visitas no mesmo horario (1 visita por slot).
// TRAVA (dez/2026): se o evento que ocupa o horario e DA MESMA PESSOA
// (mesmo telefone) e comeca no mesmo horario, a visita ja existe.
// Nesse caso devolve ja_agendado em vez de "ocupado" e NAO cria outro evento.
// Sem telefone para comparar, funciona exatamente como antes.
const TZ = 'America/Sao_Paulo';
const v = $('Validar Visita').first().json;
const ini = DateTime.fromISO(v.inicio).setZone(TZ);
const fim = DateTime.fromISO(v.fim).setZone(TZ);

// Telefones de um texto, reduzidos aos 8 ultimos digitos
// (casa com ou sem 55, DDD, nono digito, espaco, parenteses ou traco).
const telefones = (txt) => {
  const achados = new Set();
  for (const m of String(txt ?? '').match(/\+?\d[\d\s().-]{8,}\d/g) ?? []) {
    const d = m.replace(/\D/g, '');
    if (d.length >= 10 && d.length <= 13) achados.add(d.slice(-8));
  }
  return achados;
};
const telNovo = telefones(`${v.descricao ?? ''} ${v.titulo ?? ''}`);

let ocupado = false;
let doMesmoLead = null;
for (const it of $input.all()) {
  const e = it.json ?? {};
  if (!e.start || e.status === 'cancelled') continue;
  let oi, of_;
  if (e.start.dateTime && e.end?.dateTime) {
    oi = DateTime.fromISO(e.start.dateTime).setZone(TZ);
    of_ = DateTime.fromISO(e.end.dateTime).setZone(TZ);
  } else if (e.start.date) {
    const d = DateTime.fromISO(e.start.date, { zone: TZ });
    oi = d.startOf('day'); of_ = d.endOf('day');
  } else continue;
  if (ini < of_ && fim > oi) {
    const telEvento = telefones(`${e.description ?? ''} ${e.summary ?? ''}`);
    const mesmaPessoa = [...telNovo].some((t) => telEvento.has(t));
    if (mesmaPessoa && oi.toMillis() === ini.toMillis()) doMesmoLead = doMesmoLead ?? e;
    else ocupado = true;
  }
}

if (doMesmoLead) {
  return [{ json: { livre: false, ja_agendado: true, event_id: doMesmoLead.id ?? null,
    inicio: v.inicio, rotulo: v.rotulo } }];
}

if (ocupado) {
  return [{ json: { livre: false, motivo: 'Esse horario acabou de ser ocupado. '
    + 'Chame BuscarHorariosDisponiveis e ofereca duas opcoes novas ao lead.' } }];
}

return [{ json: { livre: true, ...v } }];
```

### Nó 2: **Resposta Erro**

É o nó que recebe a saída "false" do *Livre?*. Ele precisa saber que `ja_agendado` não é erro. Sem esta parte, a Ana receberia "NAO diga ao lead que a visita foi agendada", que é o contrário do que queremos. Apagar todo o código e colar:

```javascript
// === Resposta Erro ===
// TRAVA (dez/2026): ja_agendado vem do Checar Conflito quando a pessoa JA TEM
// visita exatamente nesse horario. Nao e erro: confirma, sem criar outro evento.
if ($json.ja_agendado === true) {
  return [{
    json: {
      ok: true,
      agendado: true,
      ja_existia: true,
      event_id: $json.event_id ?? null,
      inicio: $json.inicio,
      rotulo: $json.rotulo,
      instrucao: 'Esta pessoa JA TINHA esta visita agendada exatamente nesse horario (' + $json.rotulo + '). '
               + 'A visita esta confirmada e mantida: NAO chame CriarVisita de novo, NAO ofereca outros horarios '
               + 'e NAO diga que o horario foi ocupado ou que houve erro. '
               + 'Se o cadastro ainda nao mostra essa visita, chame MarcarVisita passando data_visita = ' + $json.inicio + '. '
               + 'Depois apenas confirme a pessoa, de forma breve, que a visita continua de pe.'
    }
  }];
}

const motivo = $json.motivo ?? 'Nao foi possivel agendar.';
return [{
  json: {
    ok: false,
    agendado: false,
    erro: motivo,
    instrucao: 'NAO diga ao lead que a visita foi agendada. ' + motivo
  }
}];
```

Salvar e **publicar** o workflow.

As recusas do *Válido?* (horário fora da grade, recesso, data passada) também passam pelo *Resposta Erro*. Elas não têm `ja_agendado`, então continuam idênticas (coberto pelo teste T19 e pela suíte do recesso).

## Validação (ambiente de teste, `testes/rodar-testes.js trava`)

11/11 cenários passaram (K01 a K11), entre eles:

- **K01, o caso da Alinne de ponta a ponta:** `CriarVisita` às 10:00 cria o evento. Uma segunda chamada idêntica responde `ok: true, ja_existia: true` com a instrução de manter a visita. A agenda continua com **1 evento**.
- K02 e K03: o mesmo telefone escrito em formatos diferentes, com e sem o nono dígito.
- K04, K05, K06, K07 e K10: tudo o que deve continuar "ocupado" continua.
- K08: horário com evento de outra pessoa e evento da própria pessoa: confirma o da pessoa, sem criar nada.
- K09 e K11: evento cancelado e pedido de outro horário livre criam normalmente.

Regressão com a trava aplicada:
- `fluxo`: 23/24, idêntico à linha de base. A única falha é o T13, o bug antigo do `reset123` (pendência 9).
- `recesso-23`: 6/6. A busca falhou na primeira rodada e passou ao repetir. Era o n8n acabando de subir, e a busca nem passa pelos nós alterados.

**O que o teste não prova:** que a descrição real dos eventos traz o telefone. O formato é pedido pela ferramenta, mas quem escreve é o modelo. **Conferir antes de aplicar:** abrir 2 ou 3 visitas recentes no Google Agenda e ver se o telefone está na descrição. Se não estiver, a trava fica inerte (não piora nada), e a correção passa a ser reforçar no prompt que a descrição leva o telefone.

## Limite conhecido (continua a pendência 12)

A trava protege **o mesmo horário**. Uma remarcação de verdade para **outro** horário cria o evento novo e não apaga o antigo, porque a Ana não tem o ID do evento antigo. Próximo passo possível, mesmo padrão e sem custo: o *Buscar Conflito* passa a olhar os próximos 30 dias. Se a pessoa já tem outra visita futura, a ferramenta devolve o `event_id` dela, e a Ana usa `DeletarEvento` com ele. Ainda não proposto formalmente.
