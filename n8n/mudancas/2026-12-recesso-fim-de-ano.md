# Mudança: recesso de fim de ano 2026/2027

**Status:** APLICADO no n8n em 17/12/2026. O export foi conferido: o código dos 3 nós é idêntico ao testado, e o prompt ganhou só o bloco do recesso.

**Dias fechados:** 24, 25, 26 e 27/12/2026 e 31/12/2026, 01, 02 e 03/01/2027. **Retorno:** 04/01/2027. Os dias 28, 29 e 30/12 funcionam normalmente.

## Por que no código e não só no prompt
O agente só oferece horários que vêm da ferramenta `BuscarHorariosDisponiveis` (workflow **Agenda Visitas**), e a grade dela não conhecia recesso. Simulação com o código atual: num pedido feito em 23/12, ela ofereceria 24, 25 e 26/12; em 31/12, ofereceria 31/12, 01 e 02/01. Uma instrução só no prompt seria uma regra "pedida" ao modelo. No código, a regra é garantida: o dia simplesmente não existe para a ferramenta.

## As 3 camadas
1. **Janela Da Busca:** lista de dias fechados e janela estendida. O código atual busca "hoje + 3 dias"; em 31/12 isso daria só dias fechados e zero opções. Agora os dias fechados não contam, e a busca anda até achar 3 dias.
2. **Montar Horários:** pula os dias fechados (2 linhas).
3. **Validar Visita:** recusa a criação de visita em dia fechado, mesmo se o modelo tentar.
4. **Prompt do AI Agent:** um bloco curto para a Ana *explicar* o recesso com naturalidade e não prometer atendimento humano nesses dias.

## Testes (simulação local com Luxon e agenda vazia)
| Pedido feito em | Código atual oferece | Novo oferece |
|---|---|---|
| 22/12 15h | 22, 23, **24** | 22, 23, 28 |
| 23/12 19h | **24, 25, 26** | 28, 29, 30 |
| 26/12 09h | **26**, 28, 29 | 28, 29, 30 |
| 30/12 10h | 30, **31, 01** | 30, 04, 05 |
| 31/12 08h | **31, 01, 02** | 04, 05, 06 |
| 04/01 em diante | igual | igual |

Regressão: de 04/01 a 01/03/2027, com testes a cada 5 h, **0 diferenças** em relação ao código atual. Validar Visita recusa 24/12, 26/12, 31/12 e 02/01 e aceita 28/12 e 04/01.

---

## 1. Workflow `Agenda Visitas` → nó **Janela Da Busca** (substituir o código inteiro)
```javascript
// === Janela Da Busca ===
// Define o intervalo que vamos consultar no Google Calendar.
const TZ = 'America/Sao_Paulo';
const HORIZONTE_DIAS = 3;   // hoje + 3 dias (dias fechados abaixo nao contam)

// DIAS FECHADOS (recesso/feriado), formato AAAA-MM-DD.
// ATENCAO: manter IGUAL a lista do no "Validar Visita".
const DIAS_FECHADOS = [
  '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27',
  '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'
];
const fechado = new Set(DIAS_FECHADOS);

const agora = $now.setZone(TZ);

// Estende a janela pulando os dias fechados, para nunca ficar sem opcoes.
// Sem dia fechado no caminho, o resultado e identico ao original (hoje + 3).
let fim = agora.startOf('day');
let contados = 0;
while (contados < HORIZONTE_DIAS) {
  fim = fim.plus({ days: 1 });
  if (!fechado.has(fim.toISODate())) contados++;
}

return [{
  json: {
    periodo: String($json.periodo ?? '').toLowerCase().trim(),
    timeMin: agora.startOf('day').toISO(),
    timeMax: fim.endOf('day').toISO(),
    agora_iso: agora.toISO(),
    dias_fechados: DIAS_FECHADOS
  }
}];
```

## 2. Workflow `Agenda Visitas` → nó **Montar Horários** (substituir o código inteiro)
Só 2 linhas mudam em relação ao atual: `const fechados = ...` e `const regra = fechados.has(...) ? null : ...`.
```javascript
// === Montar Horários ===
// Gera a grade de funcionamento, remove o que ja esta ocupado e o que ja passou.
// ESTA e a unica fonte de horario valido do sistema.
const TZ = 'America/Sao_Paulo';
const PASSO_MIN   = 30;    // duracao de cada visita
const LEAD_MIN    = 60;    // antecedencia minima para oferecer um horario
const MAX_OPCOES  = 8;     // teto de opcoes devolvidas
const ESPACO_MIN  = 90;    // distancia minima entre duas opcoes do mesmo dia
const POR_DIA_MAX = 3;     // no maximo 3 opcoes por dia, pra variar os dias

// Grade: 1=segunda ... 7=domingo. [primeiro inicio, ultimo inicio]
const GRADE = {
  1: ['08:00', '19:30'],
  2: ['08:00', '19:30'],
  3: ['08:00', '19:30'],
  4: ['08:00', '19:30'],
  5: ['08:00', '19:30'],
  6: ['08:30', '11:30'],
  7: null                  // domingo fechado
};

const ctx    = $('Janela Da Busca').first().json;
const agora  = DateTime.fromISO(ctx.agora_iso).setZone(TZ);
const limite = agora.plus({ minutes: LEAD_MIN });
const timeMin = DateTime.fromISO(ctx.timeMin).setZone(TZ);
const timeMax = DateTime.fromISO(ctx.timeMax).setZone(TZ);
const fechados = new Set(ctx.dias_fechados ?? []);   // recesso/feriado (vem do no Janela Da Busca)

// --- periodo pedido (opcional) ---
const p = String(ctx.periodo ?? '').toLowerCase();
let faixa = null;
if (/(manh|matut)/.test(p))      faixa = [0, 12];
else if (/(tarde|vesper)/.test(p)) faixa = [12, 18];
else if (/(noite|notur)/.test(p))  faixa = [18, 24];

// --- ocupados vindos do Google Calendar ---
const ocupados = [];
for (const it of $input.all()) {
  const e = it.json ?? {};
  if (!e.start) continue;
  if (e.status === 'cancelled') continue;
  if (e.start.dateTime && e.end?.dateTime) {
    ocupados.push([
      DateTime.fromISO(e.start.dateTime).setZone(TZ),
      DateTime.fromISO(e.end.dateTime).setZone(TZ)
    ]);
  } else if (e.start.date) {  // evento de dia inteiro bloqueia o dia todo
    const d = DateTime.fromISO(e.start.date, { zone: TZ });
    ocupados.push([d.startOf('day'), d.endOf('day')]);
  }
}

const conflita = (ini, fim) =>
  ocupados.some(([oi, of_]) => ini < of_ && fim > oi);

// --- gera a grade, espalhando as opcoes ---
const horarios = [];
let dia = timeMin.startOf('day');

while (dia <= timeMax && horarios.length < MAX_OPCOES) {
  const regra = fechados.has(dia.toISODate()) ? null : GRADE[dia.weekday];
  if (regra) {
    const [hIni, mIni] = regra[0].split(':').map(Number);
    const [hFim, mFim] = regra[1].split(':').map(Number);
    let slot = dia.set({ hour: hIni, minute: mIni, second: 0, millisecond: 0 });
    const ultimo = dia.set({ hour: hFim, minute: mFim, second: 0, millisecond: 0 });

    let noDia = 0;
    let ultimoAceito = null;

    while (slot <= ultimo && noDia < POR_DIA_MAX && horarios.length < MAX_OPCOES) {
      const fim = slot.plus({ minutes: PASSO_MIN });
      const dentroDaFaixa = !faixa || (slot.hour >= faixa[0] && slot.hour < faixa[1]);
      const espacado = !ultimoAceito || slot.diff(ultimoAceito, 'minutes').minutes >= ESPACO_MIN;
      if (slot >= limite && dentroDaFaixa && espacado && !conflita(slot, fim)) {
        horarios.push({
          inicio: slot.toISO(),
          fim: fim.toISO(),
          rotulo: slot.setLocale('pt-BR').toFormat("cccc, dd/LL 'às' HH:mm")
        });
        ultimoAceito = slot;
        noDia++;
      }
      slot = slot.plus({ minutes: PASSO_MIN });
    }
  }
  dia = dia.plus({ days: 1 });
}

if (horarios.length === 0) {
  return [{
    json: {
      ok: true,
      total: 0,
      horarios: [],
      instrucao: 'Nenhum horario disponivel no periodo pedido dentro dos proximos dias. '
               + 'Chame esta ferramenta de novo SEM o parametro periodo para ver as opcoes mais proximas. '
               + 'Nunca invente um horario.'
    }
  }];
}

return [{
  json: {
    ok: true,
    total: horarios.length,
    horarios,
    instrucao: 'Ofereca ao lead APENAS 2 destes horarios, os dois primeiros que fizerem sentido. '
             + 'Nunca ofereca um horario que nao esteja nesta lista. '
             + 'Para agendar, use CriarVisita com o campo inicio exatamente igual ao valor "inicio" da opcao escolhida.'
  }
}];
```

## 3. Workflow `Agenda Visitas` → nó **Validar Visita** (substituir o código inteiro)
```javascript
// === Validar Visita ===
// Guard determinístico: recusa qualquer horario fora da grade de funcionamento.
const TZ = 'America/Sao_Paulo';
const PASSO_MIN = 30;
const HORIZONTE_DIAS_CRIAR = 30;

const GRADE = {
  1: ['08:00', '19:30'],
  2: ['08:00', '19:30'],
  3: ['08:00', '19:30'],
  4: ['08:00', '19:30'],
  5: ['08:00', '19:30'],
  6: ['08:30', '11:30'],
  7: null
};
// DIAS FECHADOS (recesso/feriado), formato AAAA-MM-DD.
// ATENCAO: manter IGUAL a lista do no "Janela Da Busca".
const DIAS_FECHADOS = [
  '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27',
  '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'
];

const DIAS = { 1:'segunda-feira', 2:'terça-feira', 3:'quarta-feira', 4:'quinta-feira',
               5:'sexta-feira', 6:'sábado', 7:'domingo' };

const recusa = (motivo) => [{ json: { valido: false, motivo } }];

const bruto = String($json.inicio ?? '').trim();
if (!bruto) return recusa('O campo inicio nao foi enviado. Chame BuscarHorariosDisponiveis e use um dos horarios retornados.');

const ini = DateTime.fromISO(bruto, { setZone: true }).setZone(TZ);
if (!ini.isValid) return recusa('Data invalida. Use o formato ISO exatamente como veio de BuscarHorariosDisponiveis.');

const agora = $now.setZone(TZ);
if (ini <= agora) return recusa('Esse horario ja passou. Chame BuscarHorariosDisponiveis e ofereca duas opcoes novas.');
if (ini > agora.plus({ days: HORIZONTE_DIAS_CRIAR }))
  return recusa('Esse horario esta longe demais. Agende dentro dos proximos 30 dias.');

if (DIAS_FECHADOS.includes(ini.toISODate()))
  return recusa(`A escola estara fechada em ${ini.toFormat('dd/LL')} (recesso/feriado). `
              + 'Explique isso ao lead, chame BuscarHorariosDisponiveis e ofereca duas opcoes validas.');

const regra = GRADE[ini.weekday];
if (!regra)
  return recusa(`A escola nao funciona ${DIAS[ini.weekday]}. Chame BuscarHorariosDisponiveis e ofereca duas opcoes validas.`);

const [hI, mI] = regra[0].split(':').map(Number);
const [hF, mF] = regra[1].split(':').map(Number);
const abre  = ini.set({ hour: hI, minute: mI, second: 0, millisecond: 0 });
const fecha = ini.set({ hour: hF, minute: mF, second: 0, millisecond: 0 });

if (ini < abre || ini > fecha)
  return recusa(`Fora do funcionamento: ${DIAS[ini.weekday]} as visitas vao das ${regra[0]} as ${regra[1]}. `
              + 'Chame BuscarHorariosDisponiveis e ofereca duas opcoes validas.');

if (![0, 30].includes(ini.minute) || ini.second !== 0)
  return recusa('Horario fora da grade. As visitas comecam sempre em ponto ou meia hora.');

return [{
  json: {
    valido: true,
    inicio: ini.toISO(),
    fim: ini.plus({ minutes: PASSO_MIN }).toISO(),
    rotulo: ini.setLocale('pt-BR').toFormat("cccc, dd/LL 'às' HH:mm"),
    titulo: String($('Início').first().json.titulo ?? '').trim() || 'Visita agendada',
    descricao: String($('Início').first().json.descricao ?? '').trim()
  }
}];
```

## 4. Workflow `Atendente Oficial` → nó **AI Agent** → System Message
Colar este bloco **logo depois** do parágrafo que termina em "...(ver ESTRATÉGIA DE AGENDAMENTO)." (seção CONTEXTO DINÂMICO), com uma linha em branco antes e outra depois:
```
=== RECESSO DE FIM DE ANO (2026/2027) ===
A escola fica FECHADA nos dias 24, 25, 26 e 27 de dezembro e 31 de dezembro, 1, 2 e 3 de janeiro. Volta a funcionar normalmente na segunda-feira, 4 de janeiro de 2027. Nos dias 28, 29 e 30 de dezembro funciona normalmente.
- Nunca ofereça nem aceite visita nos dias de recesso. A ferramenta BuscarHorariosDisponiveis já não retorna esses dias. Se a pessoa pedir um deles, explique com naturalidade que a escola estará em recesso e ofereça as opções que a ferramenta trouxe.
- O atendimento humano também para nesses dias. Se precisar escalar durante o recesso, diga que a equipe retorna no próximo dia de funcionamento (28/12 ou 04/01), sem prometer contato antes disso.
- Só fale do recesso quando for relevante (a pessoa citar data, visita, matrícula ou atendimento nesse período). Não abra a conversa falando disso.
```

## Depois do recesso
As datas passadas não atrapalham, porque nenhum dia passado é oferecido. Para o próximo feriado, basta editar a lista `DIAS_FECHADOS` **nos dois nós** (Janela Da Busca e Validar Visita) e o bloco do prompt.
