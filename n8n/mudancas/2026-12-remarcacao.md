# Proposta: remarcação sem evento órfão (uma pessoa, uma visita futura)

**Status:** **APLICADO em 19/12/2026.** Conferido no export: os 16 nós, as ligações e a linha do prompt estão idênticos ao testado. Inclui a trava (`2026-12-trava-checar-conflito.md`): quem aplicar esta não precisa aplicar a trava separada.
**Resolve:** pendência 12 do CLAUDE.md, e também os eventos duplicados em horários diferentes (caso Adrielle 9:00, 9:30 e 10:00 em 19/12).

## O problema

A Ana não guarda o ID do evento entre um turno e outro (a memória guarda só o texto). Por isso, quando a pessoa remarca, ou quando a Ana se confunde e agenda de novo, o evento novo é criado e **o antigo fica na agenda**. A trava resolve só o caso do **mesmo horário**.

## A regra nova (determinística, no código, sem depender da IA)

**Uma pessoa tem no máximo uma visita futura.** Quando o `CriarVisita` cria uma visita, o próprio workflow apaga as **outras visitas futuras da mesma pessoa**. Quem é "a mesma pessoa" é decidido pelo mesmo critério da trava: o telefone na descrição, pelos 8 últimos dígitos.

Só apaga um evento que cumpre **todas** as condições:
- tem o mesmo telefone;
- o título começa com "Visita" (um evento de matrícula ou reunião com o telefone dela nunca é tocado);
- ainda não aconteceu;
- não está cancelado;
- está nos próximos 31 dias.

A ordem é: **primeiro cria a nova, depois apaga as antigas.** A pessoa nunca fica sem visita. Se apagar falhar, a nova continua valendo, e a ferramenta passa à Ana o ID do evento antigo para ela usar o `DeletarEvento`.

O que acontece na agenda é sempre o último horário que a Ana confirmou para a pessoa, e o `MarcarVisita` grava esse mesmo horário no cadastro.

## O que muda no workflow *24 de março - Agenda Visitas*

| Nó | Mudança |
|---|---|
| Buscar Conflito | Janela de busca: de "só o horário pedido" para "agora até +31 dias". A checagem de conflito continua olhando só o horário pedido. |
| Checar Conflito | Trava + lista as visitas antigas da mesma pessoa (`antigas`). |
| Resposta Erro | Trava (`ja_agendado` não é erro). |
| Resposta OK | Informa à Ana quais visitas antigas foram canceladas (ou o ID, se falhou). Sem antigas, o texto é igual ao de hoje. |
| **Tem Visita Antiga?** (novo, IF) | Se não há antigas, vai direto para a *Resposta OK*. |
| **Separar Antigas** (novo, Code) | Um item por visita antiga. |
| **Apagar Antiga** (novo, Google Calendar → Delete) | Apaga cada uma. Em erro, segue em frente (`continueRegularOutput`). |

O recesso (*Janela Da Busca* e *Validar Visita*) e a busca de horários (*Buscar Ocupados* e *Montar Horários*) **não mudam**.

## Como aplicar (substituir o workflow inteiro, evita erro de ligação)

1. No n8n, abrir **24 de março - Agenda Visitas**. Tem que ser **o mesmo workflow**, não criar um novo: o *MCP Tools* chama este pelo ID.
2. `Ctrl+A` e `Delete` (apaga todos os nós da tela).
3. Abrir `2026-12-remarcacao-agenda-visitas.json` (este diretório), copiar **todo** o conteúdo e colar na tela com `Ctrl+V`.
4. Abrir **Apagar Antiga** e conferir se a credencial *Google Calendar - escola* está selecionada. Fazer o mesmo nos outros 3 nós do Google, se algum aparecer com alerta.
5. Salvar e **publicar**.

### Ajuste de 1 linha no prompt (Atendente Oficial → AI Agent → System Message)

Trocar:
```
Para remarcar, use DeletarEvento no evento antigo e CriarVisita no horário novo. Nunca prometa um horário que não veio de BuscarHorariosDisponiveis.
```
por:
```
Para remarcar, chame só o CriarVisita no horário novo: a visita anterior da pessoa é cancelada automaticamente pela ferramenta (não use DeletarEvento para remarcar). Nunca prometa um horário que não veio de BuscarHorariosDisponiveis.
```
Sem essa troca, o código funciona, mas a Ana pode tentar um `DeletarEvento` sem ter o ID e se enrolar.

## Validação (ambiente de teste)

| Suíte | Resultado |
|---|---|
| `remarcacao` (M01–M11) | **11/11** |
| `trava` com a remarcação (`REMARCACAO=1`) | **11/11** |
| `fluxo` (regressão) | **23/24**, idêntico à linha de base (só o T13 `reset123`, bug antigo) |
| `recesso-23` e `recesso-30` (relógio simulado) | **6/6** e **3/3** |

Cenários da remarcação:
- **M01** remarcação real;
- **M02** caso Adrielle (9:00 → 9:30 → 10:00 termina com 1 evento, o das 10:00);
- **M03** visita de outra pessoa intacta;
- **M04** evento não-visita da mesma pessoa intacto;
- **M05** pedido sem telefone se comporta como hoje;
- **M06** horário novo ocupado: não cria e **não apaga** a antiga;
- **M07** mesmo horário (trava);
- **M08** falha ao apagar: a nova fica e a Ana recebe o ID;
- **M09** duas antigas: as duas saem;
- **M10** evento já cancelado é ignorado;
- **M11** sem antiga: resposta idêntica à de hoje.

## Limites que continuam

- **Cancelamento sem remarcar** ("não vou mais"): a Ana ainda não tem o ID para apagar. O evento fica na agenda até a equipe apagar. Impacto baixo: ocupa um horário, mas ninguém aparece.
- Duas pessoas diferentes agendando com **o mesmo telefone** (ex.: mãe marcando para dois filhos): a segunda visita substitui a primeira. Caso raro. Se acontecer, agendar a segunda manualmente pela agenda.
- Uma visita antiga marcada a mais de 31 dias não é encontrada. O `CriarVisita` só aceita até 30 dias, então isso só acontece com evento criado à mão.
