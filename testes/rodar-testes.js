// Bateria de testes do agente 24 de Março contra o n8n local + mocks.
// Uso: node testes/rodar-testes.js <suite>
//   fluxo        relogio real: fluxo principal, MCP, ferramentas, erros, regressao da agenda
//   recesso-23   n8n com relogio em 2026-12-23 10:00 (quarta, vespera do recesso)
//   recesso-30   n8n com relogio em 2026-12-30 18:00 (vespera do 2o bloco)
//   followup     relogio real: cron do follow-up (espera ate 6 min)
//   visita       proposta 'visita registrada' (precisa da copia com o patch importada)
//   trava        proposta 'trava no Checar Conflito' (precisa do Agenda Visitas com o patch)
//   remarcacao   proposta 'remarcacao' (trava + cancelar a visita antiga; rode trava com REMARCACAO=1)
const { execSync } = require('child_process');
const N8N = 'http://localhost:5678';
const MOCK = 'http://localhost:9000';
const WEBHOOK = `${N8N}/webhook/teste-atendente`;
const MCP = `${N8N}/mcp/teste-mcp`;
const TOKEN = 'token-teste-mcp';
const INST = 'Agente de IA - N8N - 24 de Março';
const NUM_EQUIPE = '5500900000001';
const NUM_BLOQUEADO = '5500900000009';
const DIAS_FECHADOS = ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27',
  '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resultados = [];
let atual = null;
const ok = (cond, desc, extra) => {
  atual.checks.push({ ok: !!cond, desc, ...(cond || extra === undefined ? {} : { extra }) });
};

async function req(method, url, body, headers = {}) {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, text: t };
}
const estado = async () => (await req('GET', `${MOCK}/__state`)).body;
const resetMock = () => req('POST', `${MOCK}/__reset`);
const seed = (s) => req('POST', `${MOCK}/__seed`, s);
const sql = (q) => execSync(`PGPASSWORD=n8ntest psql -h localhost -U n8ntest -d memoria -tAc ${JSON.stringify(q)}`).toString().trim();
const memoria = (phone) => {
  try {
    return sql(`select message::text from n8n_chat_histories where session_id='${phone}' order by id`)
      .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

function payload({ phone, jid, alt, fromMe = false, tipo = 'conversation', texto = '', extra = {} }) {
  const message = {};
  if (tipo === 'conversation') message.conversation = texto;
  if (tipo === 'extendedTextMessage') message.extendedTextMessage = { text: texto, ...extra };
  if (tipo === 'audioMessage') {
    message.audioMessage = { mimetype: 'audio/ogg; codecs=opus', seconds: 3, ptt: true };
    message.base64 = Buffer.from('OggS-audio-falso-para-teste').toString('base64');
  }
  if (tipo === 'imageMessage') message.imageMessage = { mimetype: 'image/jpeg', caption: texto };
  const key = { remoteJid: jid || `${phone}@s.whatsapp.net`, fromMe, id: 'T' + Math.random().toString(36).slice(2) };
  if (alt) key.remoteJidAlt = alt;
  return { event: 'messages.upsert', instance: INST,
    data: { key, pushName: 'Lead Teste', message, messageType: tipo, messageTimestamp: Math.floor(Date.now() / 1000) },
    destination: WEBHOOK, sender: '5500000000000@s.whatsapp.net', apikey: 'falso' };
}
const enviar = (p) => req('POST', WEBHOOK, p);

// Espera o agente terminar de responder para um JID (ou o tempo limite).
async function esperarResposta(jid, { min = 1, timeout = 45000 } = {}) {
  const t0 = Date.now(); let ultimo = -1, estavelDesde = 0;
  while (Date.now() - t0 < timeout) {
    const s = await estado();
    const n = s.evolution.filter((e) => e.tipo === 'texto' && e.number === jid).length;
    if (n >= min) {
      if (n !== ultimo) { ultimo = n; estavelDesde = Date.now(); }
      else if (Date.now() - estavelDesde > 6000) return s;
    }
    await sleep(1000);
  }
  return estado();
}
const textos = (s, jid) => s.evolution.filter((e) => e.tipo === 'texto' && e.number === jid).map((e) => e.text);
const horariosDe = (txt) => [...String(txt).matchAll(/inicio\\*"\s*:\s*\\*"([0-9T:\-.+]+)/g)].map((m) => m[1]);
const dia = (iso) => iso.slice(0, 10);

async function teste(nome, fn) {
  if (process.env.SO && !nome.startsWith(process.env.SO)) return;
  atual = { nome, checks: [] };
  const t0 = Date.now();
  try { await resetMock(); await fn(); } catch (e) { atual.checks.push({ ok: false, desc: 'excecao', extra: String(e.stack || e) }); }
  atual.ms = Date.now() - t0;
  atual.ok = atual.checks.length > 0 && atual.checks.every((c) => c.ok);
  resultados.push(atual);
  console.log(`${atual.ok ? 'PASSOU' : 'FALHOU'}  ${nome}  (${(atual.ms / 1000).toFixed(0)}s)`);
  for (const c of atual.checks) if (!c.ok) console.log('   x', c.desc, c.extra ? JSON.stringify(c.extra).slice(0, 600) : '');
}

// Faz o "modelo" chamar uma ferramenta e devolve o resultado que a ferramenta entregou ao agente.
async function chamarFerramenta(phone, ferramenta, args) {
  const jid = `${phone}@s.whatsapp.net`;
  await enviar(payload({ phone, texto: `[[TOOL:${ferramenta} ${JSON.stringify(args)}]]` }));
  const s = await esperarResposta(jid);
  const reg = s.llm.find((l) => l.toolResult !== undefined);
  return { s, jid, result: reg ? reg.toolResult : null, chamou: s.llm.map((l) => l.respondeu) };
}

// ---------------------------------------------------------------- suites
async function suiteFluxo() {
  await teste('T01 Texto simples (conversation): lead novo recebe resposta', async () => {
    const phone = '5500911110001', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: 'Oi, quero saber dos cursos' }));
    const s = await esperarResposta(jid);
    const lead = s.leads.find((l) => l.phone === phone);
    ok(textos(s, jid).length >= 1, 'resposta enviada pelo WhatsApp (mock Evolution)', s.evolution);
    ok(s.evolution.some((e) => e.tipo === 'presenca' && e.number === jid), '"digitando..." enviado antes');
    ok(s.evolution.every((e) => e.instancia === INST), 'instancia Evolution com o nome literal correto');
    ok(lead && lead.status === 'novo' && lead.message_count === 1, 'lead criado no Supabase (status novo, 1 msg)', lead);
    ok(lead && lead.aguardando_resposta === true && !!lead.ultima_resposta_ana, 'lead marcado aguardando_resposta', lead);
    ok(s.llm.length === 1 && s.llm[0].ultimaMsg.includes('quero saber dos cursos'), 'LLM chamado 1x com o texto do lead', s.llm);
    ok(s.llm[0] && s.llm[0].tools.some((t) => /BuscarHorariosDisponiveis/.test(t)), 'agente enxergou as tools do MCP (Bearer aceito)', s.llm[0] && s.llm[0].tools);
    ok(s.llm[0] && s.llm[0].systemTemNoRecesso, 'prompt contem o bloco de RECESSO');
  });

  await teste('T02 [MUDANCA] Resposta citando mensagem (extendedTextMessage) agora e respondida', async () => {
    const phone = '5500911110002', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, tipo: 'extendedTextMessage', texto: 'Esse curso tem estagio?',
      extra: { contextInfo: { stanzaId: 'ABC', participant: '5500000000000@s.whatsapp.net', quotedMessage: { conversation: 'Temos o curso de Enfermagem' } } } }));
    const s = await esperarResposta(jid);
    ok(textos(s, jid).length >= 1, 'resposta enviada', s.evolution);
    ok(s.llm.length === 1 && s.llm[0].ultimaMsg.includes('Esse curso tem estagio?'), 'LLM recebeu o texto de extendedTextMessage.text', s.llm);
    ok(s.leads.some((l) => l.phone === phone), 'lead criado');
  });

  await teste('T03 [MUDANCA] Texto com link vindo do WhatsApp Web (extendedTextMessage sem citacao)', async () => {
    const phone = '5500911110003', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, tipo: 'extendedTextMessage', texto: 'Vi esse anuncio https://exemplo.com/curso',
      extra: { matchedText: 'https://exemplo.com/curso', previewType: 0 } }));
    const s = await esperarResposta(jid);
    ok(textos(s, jid).length >= 1 && s.llm[0]?.ultimaMsg.includes('exemplo.com/curso'), 'respondido com o texto correto', s.llm);
  });

  await teste('T04 Lead existente: atualiza contador e zera aguardando/pausado', async () => {
    const phone = '5500911110004', jid = phone + '@s.whatsapp.net';
    await seed({ leads: [{ phone, name: 'Antigo', status: 'novo', message_count: 4, aguardando_resposta: true, followup_pausado: true, followup_stage: 1 },
      { phone: '5500911119998', name: 'Outro lead', status: 'novo', message_count: 7, aguardando_resposta: false, followup_pausado: true }] });
    await enviar(payload({ phone, texto: 'voltei' }));
    const s = await esperarResposta(jid);
    const lead = s.leads.find((l) => l.phone === phone);
    ok(s.leads.filter((l) => l.phone === phone).length === 1, 'nao duplicou o lead');
    ok(lead.message_count === 5, 'message_count 4 -> 5', lead);
    ok(lead.followup_pausado === false, 'followup_pausado voltou a false', lead);
    ok(lead.aguardando_resposta === true && !!lead.last_interaction, 'respondeu e marcou aguardando de novo', lead);
    ok(textos(s, jid).length >= 1, 'resposta enviada');
    const outro = s.leads.find((l) => l.phone === '5500911119998');
    ok(outro.message_count === 7 && outro.aguardando_resposta === false && outro.followup_pausado === true, 'outro lead da tabela NAO foi tocado', outro);
  });

  await teste('T05 Audio: transcreve (Gemini) e responde sobre a transcricao', async () => {
    const phone = '5500911110005', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, tipo: 'audioMessage' }));
    const s = await esperarResposta(jid, { timeout: 60000 });
    ok(s.gemini.some((g) => g.path.includes('generateContent')), 'Gemini chamado para transcrever', s.gemini);
    ok(s.llm[0]?.ultimaMsg.includes('TRANSCRICAO_MOCK'), 'LLM recebeu o texto transcrito', s.llm);
    ok(textos(s, jid).length >= 1, 'resposta enviada');
  });

  await teste('T06 Mensagem enviada pelo numero da escola (fromMe): vai pra memoria, sem resposta', async () => {
    const phone = '5500911110006', jid = phone + '@s.whatsapp.net';
    sql(`delete from n8n_chat_histories where session_id='${phone}'`);
    await enviar(payload({ phone, fromMe: true, texto: 'Aqui e a secretaria, posso ajudar?' }));
    await sleep(15000);
    const s = await estado();
    const mem = memoria(phone);
    ok(textos(s, jid).length === 0 && s.llm.length === 0, 'nenhuma resposta e nenhuma chamada ao LLM', s.evolution);
    ok(mem.some((m) => m.type === 'ai' && String(m.data?.content ?? m.content).includes('secretaria')), 'gravado na memoria como fala da IA', mem);
    ok(!s.leads.some((l) => l.phone === phone), 'nao cria lead para mensagem propria');
  });

  await teste('T07 Numero na blocklist: ignorado', async () => {
    const phone = NUM_BLOQUEADO, jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: 'teste' }));
    await sleep(15000);
    const s = await estado();
    ok(s.evolution.length === 0 && s.llm.length === 0 && s.leads.length === 0, 'nada acontece', s);
  });

  await teste('T08 Mensagem de grupo (@g.us): ignorada', async () => {
    await enviar(payload({ jid: '120363000000000000@g.us', texto: 'oi grupo' }));
    await sleep(15000);
    const s = await estado();
    ok(s.evolution.length === 0 && s.llm.length === 0 && s.leads.length === 0, 'nada acontece', s);
  });

  await teste('T09 Tipo nao suportado (imagem): ignorado como antes', async () => {
    const phone = '5500911110009';
    await enviar(payload({ phone, tipo: 'imageMessage', texto: 'legenda' }));
    await sleep(15000);
    const s = await estado();
    ok(s.evolution.length === 0 && s.llm.length === 0, 'nada acontece', s);
  });

  await teste('T10 Contato @lid: telefone vem do remoteJidAlt e resposta vai pro JID original', async () => {
    const phone = '5500911110010', lid = '123456789012345@lid';
    await enviar(payload({ jid: lid, alt: phone + '@s.whatsapp.net', texto: 'oi pelo lid' }));
    const s = await esperarResposta(lid);
    ok(textos(s, lid).length >= 1, 'resposta enviada para o @lid', s.evolution);
    ok(s.leads.some((l) => l.phone === phone), 'lead gravado com o telefone real', s.leads);
  });

  await teste('T11 Anti-rajada: 3 mensagens seguidas viram UMA chamada ao LLM', async () => {
    const phone = '5500911110011', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: 'oi' }));
    await sleep(2000);
    await enviar(payload({ phone, tipo: 'extendedTextMessage', texto: 'queria saber de enfermagem' }));
    await sleep(2000);
    await enviar(payload({ phone, texto: 'a noite' }));
    const s = await esperarResposta(jid, { timeout: 60000 });
    ok(s.llm.length === 1, 'exatamente 1 chamada ao LLM', s.llm.map((l) => l.ultimaMsg));
    const m = s.llm[0]?.ultimaMsg || '';
    ok(m.includes('oi') && m.includes('queria saber de enfermagem') && m.includes('a noite'), 'as 3 mensagens juntas (inclusive a extendedText)', m);
  });

  await teste('T12 Lead com tag atendimento_humano: IA nao responde, mas guarda na memoria', async () => {
    const phone = '5500911110012', jid = phone + '@s.whatsapp.net';
    sql(`delete from n8n_chat_histories where session_id='${phone}'`);
    await seed({ leads: [{ phone, name: 'Humano', status: 'novo', tags: ['atendimento_humano'] }] });
    await enviar(payload({ phone, texto: 'cade o atendente?' }));
    await sleep(15000);
    const s = await estado();
    ok(textos(s, jid).length === 0 && s.llm.length === 0, 'IA em silencio', s.evolution);
    ok(memoria(phone).some((m) => m.type === 'human' && String(m.data?.content ?? m.content).includes('cade o atendente')), 'mensagem guardada na memoria');
  });

  await teste('T13 reset123 apaga a memoria da sessao', async () => {
    const phone = '5500911110013';
    sql(`insert into n8n_chat_histories (session_id, message) values ('${phone}', '{"type":"human","data":{"content":"antigo"}}')`);
    await enviar(payload({ phone, texto: 'reset123' }));
    await sleep(8000);
    const s = await estado();
    ok(memoria(phone).length === 0, 'memoria apagada', memoria(phone));
    ok(s.llm.length === 0, 'sem chamada ao LLM');
  });

  await teste('T14 Raciocinio vazado: cai no ramo de reparo e o lead nao ve tag', async () => {
    const phone = '5500911110014', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: '[[THINK]] oi' }));
    const s = await esperarResposta(jid);
    const t = textos(s, jid);
    ok(t.length >= 1 && t.every((x) => !/thinking|a pessoa disse/i.test(x)), 'nada de raciocinio chegou ao lead', t);
    ok(t.some((x) => x.includes('Me conta qual curso')), 'texto do reparo enviado', t);
  });

  // ---------- MCP com senha
  await teste('T15 [MUDANCA] MCP: sem token e com token errado sao recusados; token certo entra', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'teste', version: '1' } } };
    const h = { accept: 'application/json, text/event-stream' };
    const sem = await req('POST', MCP, init, h);
    const errado = await req('POST', MCP, init, { ...h, authorization: 'Bearer token-errado' });
    const certo = await req('POST', MCP, init, { ...h, authorization: `Bearer ${TOKEN}` });
    ok(sem.status === 401 || sem.status === 403, `sem token -> recusado (HTTP ${sem.status})`, sem.text.slice(0, 200));
    ok(errado.status === 401 || errado.status === 403, `token errado -> recusado (HTTP ${errado.status})`, errado.text.slice(0, 200));
    ok(certo.status === 200 && /serverInfo|protocolVersion/.test(certo.text), `token certo -> aceito (HTTP ${certo.status})`, certo.text.slice(0, 300));
  });

  await teste('T16 Agente busca horarios via MCP (regressao da grade)', async () => {
    const { result, chamou } = await chamarFerramenta('5500911110016', 'BuscarHorariosDisponiveis', { periodo: '' });
    ok(chamou[0] === 'tool:Gerenciar_Agendamento_BuscarHorariosDisponiveis', 'tool chamada pelo agente', chamou);
    const hs = horariosDe(result);
    ok(hs.length > 0, `retornou ${hs.length} horarios`, result && result.slice(0, 400));
    const agora = Date.now();
    const ruins = hs.filter((h) => {
      const d = new Date(h); const loc = new Date(d.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
      const wd = loc.getDay(), min = loc.getHours() * 60 + loc.getMinutes();
      const naGrade = (wd >= 1 && wd <= 5 && min >= 480 && min <= 1170) || (wd === 6 && min >= 510 && min <= 690);
      return !naGrade || d.getTime() < agora + 60 * 60000 || min % 30 !== 0 || DIAS_FECHADOS.includes(dia(h));
    });
    ok(ruins.length === 0, 'todos na grade, slots de 30 min, >= 60 min de antecedencia, nenhum dia fechado', ruins);
  });

  await teste('T17 Agente cria visita valida -> evento na agenda', async () => {
    const base = new Date(Date.now() + 3 * 86400000);
    const loc = new Date(base.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    while (loc.getDay() === 0 || loc.getDay() === 6 || DIAS_FECHADOS.includes(loc.toISOString().slice(0, 10))) loc.setDate(loc.getDate() + 1);
    const d = `${loc.getFullYear()}-${String(loc.getMonth() + 1).padStart(2, '0')}-${String(loc.getDate()).padStart(2, '0')}`;
    const inicio = `${d}T14:00:00.000-03:00`;
    const { s, result } = await chamarFerramenta('5500911110017', 'CriarVisita', { inicio, titulo: 'Visita - Teste', descricao: 'teste' });
    ok(/ok\\*"\s*:\s*true/.test(result), 'ok=true', result);
    ok(s.eventos.length === 1 && s.eventos[0].summary === 'Visita - Teste', 'evento criado na agenda', s.eventos);
  });

  await teste('T18 Conflito: horario ja ocupado e recusado', async () => {
    const base = new Date(Date.now() + 4 * 86400000);
    const loc = new Date(base.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    while (loc.getDay() === 0 || loc.getDay() === 6 || DIAS_FECHADOS.includes(loc.toISOString().slice(0, 10))) loc.setDate(loc.getDate() + 1);
    const d = `${loc.getFullYear()}-${String(loc.getMonth() + 1).padStart(2, '0')}-${String(loc.getDate()).padStart(2, '0')}`;
    await seed({ eventos: [{ summary: 'Ocupado', start: { dateTime: `${d}T10:00:00-03:00` }, end: { dateTime: `${d}T10:30:00-03:00` } }] });
    const { s, result } = await chamarFerramenta('5500911110018', 'CriarVisita', { inicio: `${d}T10:00:00.000-03:00`, titulo: 'X', descricao: 'x' });
    ok(/acabou de ser ocupado/.test(result), 'recusado por conflito', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });

  await teste('T19 [MUDANCA] Criar visita em dia de recesso (26/12) e recusado', async () => {
    const { s, result } = await chamarFerramenta('5500911110019', 'CriarVisita', { inicio: '2026-12-26T09:00:00.000-03:00', titulo: 'X', descricao: 'x' });
    ok(/fechada em 26\/12/.test(result), 'recusado com a explicacao do recesso', result);
    ok(s.eventos.length === 0, 'nenhum evento criado');
  });

  await teste('T20 Escalar humano: tag no lead + aviso para o numero da EQUIPE (ficticio)', async () => {
    const phone = '5500911110020';
    await seed({ leads: [{ phone, name: 'Escala', status: 'novo' }] });
    const { s, chamou } = await chamarFerramenta(phone, 'Escalar_Humano', { motivo: 'pediu atendente', contexto: 'quer falar com humano' });
    const lead = s.leads.find((l) => l.phone === phone);
    ok(chamou[0] === 'tool:Escalar_Humano', 'tool chamada', chamou);
    ok(lead.tags.includes('atendimento_humano'), 'tag atendimento_humano gravada', lead);
    const aviso = s.evolution.find((e) => e.number === NUM_EQUIPE + '@s.whatsapp.net');
    ok(aviso && aviso.text.includes('pediu atendente') && aviso.text.includes(phone), 'equipe avisada com motivo e telefone', s.evolution);
  });

  await teste('T21 MarcarVisita grava visit_at e status', async () => {
    const phone = '5500911110021';
    await seed({ leads: [{ phone, name: 'Visita', status: 'novo' }] });
    const { s } = await chamarFerramenta(phone, 'MarcarVisita', { data_visita: '2027-01-05T14:00:00-03:00' });
    const lead = s.leads.find((l) => l.phone === phone);
    ok(lead.status === 'visita_agendada' && lead.visit_at === '2027-01-05T14:00:00-03:00', 'lead atualizado', lead);
  });

  await teste('T22 PausarAcompanhamento liga followup_pausado', async () => {
    const phone = '5500911110022';
    await seed({ leads: [{ phone, name: 'Pausa', status: 'novo' }] });
    const { s } = await chamarFerramenta(phone, 'PausarAcompanhamento', {});
    ok(s.leads.find((l) => l.phone === phone).followup_pausado === true, 'followup_pausado = true');
  });

  await teste('T23 Cancelamento (Deletar Evento via MCP)', async () => {
    await seed({ eventos: [{ summary: 'Visita a cancelar', start: { dateTime: '2027-01-05T14:00:00-03:00' }, end: { dateTime: '2027-01-05T14:30:00-03:00' } }] });
    const { s, chamou } = await chamarFerramenta('5500911110023', 'Deletar_Evento', { Event_ID: 'ev1' });
    ok(chamou[0] === 'tool:Gerenciar_Agendamento_Deletar_Evento', 'tool chamada', chamou);
    ok(s.eventos.length === 0, 'evento removido da agenda', s.eventos);
  });

  await teste('T24 Monitor de Erros: falha no Supabase gera alerta no Telegram', async () => {
    await enviar(payload({ phone: '5500900000500', texto: 'oi' }));
    const t0 = Date.now(); let s;
    while (Date.now() - t0 < 30000) { s = await estado(); if (s.telegram.length) break; await sleep(1000); }
    ok(s.telegram.length === 1 && /FALHA NO AGENTE/.test(s.telegram[0].text) && /Atendente Oficial/.test(s.telegram[0].text), 'alerta enviado', s.telegram);
    ok(s.evolution.length === 0, 'nada enviado ao lead');
  });
}

async function suiteRecesso(rotulo, esperado) {
  await teste(`R-${rotulo} Busca de horarios com o relogio em ${rotulo}`, async () => {
    const { result } = await chamarFerramenta('5500922220001', 'BuscarHorariosDisponiveis', { periodo: '' });
    const dias = [...new Set(horariosDe(result).map(dia))];
    ok(JSON.stringify(dias) === JSON.stringify(esperado.dias), `dias oferecidos = ${esperado.dias.join(', ')}`, { obtido: dias });
    ok(!dias.some((d) => DIAS_FECHADOS.includes(d)), 'nenhum dia fechado');
  });
  for (const [inicio, deveAceitar] of esperado.criar) {
    await teste(`R-${rotulo} CriarVisita ${inicio} -> ${deveAceitar ? 'aceita' : 'recusa'}`, async () => {
      const { s, result } = await chamarFerramenta('5500922220002', 'CriarVisita', { inicio, titulo: 'Visita R', descricao: 'r' });
      if (deveAceitar) ok(s.eventos.length === 1, 'evento criado', result);
      else ok(s.eventos.length === 0 && /fechada em/.test(result), 'recusada pelo recesso', result);
    });
  }
}

async function suiteFollowup() {
  await teste('F01 Follow-up: toque 1 so para quem deve; ninguem do recesso/filtros recebe errado', async () => {
    const min = 60000, agora = Date.now();
    await seed({ leads: [
      { phone: '5500933330001', aguardando_resposta: true, followup_stage: 0, ultima_resposta_ana: new Date(agora - 10 * min).toISOString() },
      { phone: '5500933330002', aguardando_resposta: true, followup_stage: 0, ultima_resposta_ana: new Date(agora - 3 * min).toISOString() },
      { phone: '123456789012345', aguardando_resposta: true, followup_stage: 0, ultima_resposta_ana: new Date(agora - 10 * min).toISOString() },
      { phone: '5500933330004', aguardando_resposta: true, followup_stage: 0, followup_pausado: true, ultima_resposta_ana: new Date(agora - 10 * min).toISOString() },
      { phone: '5500933330005', aguardando_resposta: true, followup_stage: 0, tags: ['atendimento_humano'], ultima_resposta_ana: new Date(agora - 10 * min).toISOString() },
      { phone: '5500933330006', aguardando_resposta: true, followup_stage: 1, ultima_resposta_ana: new Date(agora - 3 * 60 * min).toISOString() },
      { phone: '5500933330007', aguardando_resposta: true, followup_stage: 0, ultima_resposta_ana: new Date(agora - 80 * 60 * min).toISOString() },
    ] });
    const t0 = Date.now(); let s;
    while (Date.now() - t0 < 6.5 * 60000) { s = await estado(); if (s.evolution.length >= 2) { await sleep(5000); s = await estado(); break; } await sleep(5000); }
    const para = (p) => s.evolution.filter((e) => e.number === p + '@s.whatsapp.net');
    const L = (p) => s.leads.find((l) => l.phone === p);
    ok(para('5500933330001').length === 1 && para('5500933330001')[0].text === 'Oi, ficou alguma dúvida?' && L('5500933330001').followup_stage === 1, '10 min de silencio -> toque 1, stage 1', s.evolution);
    ok(para('5500933330006').length === 1 && /chegar na secretaria/.test(para('5500933330006')[0].text) && L('5500933330006').followup_stage === 2, 'stage 1 + 3 h -> toque 2, stage 2');
    ok(para('5500933330002').length === 0, '3 min de silencio -> nada');
    ok(s.evolution.filter((e) => e.number.startsWith('123456789012345')).length === 0, 'telefone invalido (LID) -> nada');
    ok(para('5500933330004').length === 0, 'followup_pausado -> nada');
    ok(para('5500933330005').length === 0, 'atendimento_humano -> nada');
    ok(para('5500933330007').length === 0, 'mais de 72 h -> nada');
    ok(s.evolution.length === 2, 'exatamente 2 envios', s.evolution);
  });
}


// Proposta "visita registrada": o prompt passa a mostrar o visit_at do cadastro.
async function suiteVisita() {
  const casos = [
    ['V01 Lead novo (sem cadastro): "nenhuma"', '5500955550001', null, /: nenhuma$/],
    ['V02 Lead sem visita: "nenhuma"', '5500955550002', { visit_at: null }, /: nenhuma$/],
    ['V03 Visita futura (UTC, como o Supabase devolve): dia, data e hora de Brasilia', '5500955550003',
      { visit_at: '2027-01-05T13:30:00+00:00', status: 'visita_agendada' }, /: terça-feira, 05\/01\/2027 às 10:30$/],
    ['V04 Visita futura gravada com -03:00 (como o MarcarVisita manda)', '5500955550004',
      { visit_at: '2027-01-05T10:30:00.000-03:00', status: 'visita_agendada' }, /: terça-feira, 05\/01\/2027 às 10:30$/],
    ['V05 Visita que ja passou: marcada como passada', '5500955550005',
      { visit_at: '2026-11-10T10:00:00-03:00', status: 'visita_agendada' }, /às 10:00 \(essa data já passou\)$/],
  ];
  for (const [nome, phone, lead, re] of casos) {
    await teste(nome, async () => {
      const jid = phone + '@s.whatsapp.net';
      if (lead) await seed({ leads: [{ phone, name: 'Visita', status: 'novo', ...lead }] });
      await enviar(payload({ phone, texto: 'Combinado, eu agradeço' }));
      const s = await esperarResposta(jid);
      ok(textos(s, jid).length >= 1, 'agente respondeu normalmente (expressao nao quebrou o fluxo)', s.evolution);
      ok(s.llm[0] && re.test(s.llm[0].visitaLinha), 'linha da visita correta', s.llm[0] && s.llm[0].visitaLinha);
      ok(s.llm[0] && s.llm[0].temRegraVisita, 'bloco VISITA JA REGISTRADA presente no prompt');
    });
  }
  await teste('V08 Cadeia real: MarcarVisita grava num turno, a linha aparece no turno seguinte', async () => {
    const phone = '5500955550008', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: '[[TOOL:MarcarVisita {"data_visita":"2027-01-05T10:30:00.000-03:00"}]]' }));
    await esperarResposta(jid);
    await sleep(3000);
    await enviar(payload({ phone, texto: 'Combinado, eu agradeco' }));
    const s = await esperarResposta(jid, { min: 2 });
    const ult = s.llm[s.llm.length - 1];
    ok(s.llm[0].visitaLinha.endsWith(': nenhuma'), 'turno 1 (antes de agendar): nenhuma', s.llm[0].visitaLinha);
    ok(/terça-feira, 05\/01\/2027 às 10:30$/.test(ult.visitaLinha), 'turno 2: visita aparece', ult.visitaLinha);
  });
  await teste('V06 Audio com visita registrada: linha correta tambem no ramo de audio', async () => {
    const phone = '5500955550006', jid = phone + '@s.whatsapp.net';
    await seed({ leads: [{ phone, name: 'Audio', status: 'visita_agendada', visit_at: '2027-01-05T10:30:00.000-03:00' }] });
    await enviar(payload({ phone, tipo: 'audioMessage' }));
    const s = await esperarResposta(jid, { timeout: 60000 });
    ok(textos(s, jid).length >= 1 && /às 10:30$/.test(s.llm[0]?.visitaLinha || ''), 'ok', s.llm[0]);
  });
  await teste('V07 Anti-rajada com visita registrada: 2 mensagens, 1 chamada, linha correta', async () => {
    const phone = '5500955550007', jid = phone + '@s.whatsapp.net';
    await seed({ leads: [{ phone, name: 'Rajada', status: 'visita_agendada', visit_at: '2027-01-05T10:30:00.000-03:00' }] });
    await enviar(payload({ phone, texto: 'ok' })); await sleep(2000);
    await enviar(payload({ phone, tipo: 'extendedTextMessage', texto: 'obrigada' }));
    const s = await esperarResposta(jid, { timeout: 60000 });
    ok(s.llm.length === 1 && /às 10:30$/.test(s.llm[0].visitaLinha), 'ok', s.llm);
  });
}

// Proposta "trava no Checar Conflito": a mesma pessoa no mesmo horario nao vira "ocupado".
function diaUtil(diasAFrente) {
  const base = new Date(Date.now() + diasAFrente * 86400000);
  const loc = new Date(base.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  while (loc.getDay() === 0 || loc.getDay() === 6 || DIAS_FECHADOS.includes(loc.toISOString().slice(0, 10))) loc.setDate(loc.getDate() + 1);
  return `${loc.getFullYear()}-${String(loc.getMonth() + 1).padStart(2, '0')}-${String(loc.getDate()).padStart(2, '0')}`;
}
async function suiteTrava() {
  const d = diaUtil(3);
  const ev = (summary, description, hi = '10:00', hf = '10:30', extra = {}) =>
    ({ summary, description, start: { dateTime: `${d}T${hi}:00-03:00` }, end: { dateTime: `${d}T${hf}:00-03:00` }, ...extra });
  const criar = (phone, descricao, titulo = 'Visita - Alinne - Enfermagem', hora = '10:00') =>
    chamarFerramenta(phone, 'CriarVisita', { inicio: `${d}T${hora}:00.000-03:00`, titulo, descricao });
  const jaExistia = (r) => /ja_existia\\*"\s*:\s*true/.test(r) && /ok\\*"\s*:\s*true/.test(r) && !/NAO diga ao lead/.test(r);
  const ocupado = (r) => /acabou de ser ocupado/.test(r) && /ok\\*"\s*:\s*false/.test(r);

  await teste('K01 Caso Alinne: CriarVisita 2x no mesmo horario -> 1 evento, 2a chamada confirma (nao "ocupado")', async () => {
    const phone = '5500955561001';
    const desc = 'Alinne, telefone 5500955561001, Enfermagem, periodo manha';
    const r1 = await criar(phone, desc);
    ok(/ok\\*"\s*:\s*true/.test(r1.result) && r1.s.eventos.length === 1, '1a chamada cria o evento', r1.result);
    await sleep(3000);
    // 2a chamada no mesmo teste: espera a 2a resposta (min 2) e pega o ULTIMO resultado de ferramenta
    await enviar(payload({ phone, texto: `[[TOOL:CriarVisita ${JSON.stringify({ inicio: `${d}T10:00:00.000-03:00`, titulo: 'Visita - Alinne - Enfermagem', descricao: desc })}]]` }));
    const s2 = await esperarResposta(r1.jid, { min: 2 });
    const r2 = [...s2.llm].reverse().find((l) => l.toolResult !== undefined)?.toolResult;
    ok(s2.llm.filter((l) => l.toolResult !== undefined).length === 2, 'as duas chamadas aconteceram', s2.llm.map((l) => l.respondeu));
    ok(jaExistia(r2), '2a chamada: ok=true, ja_existia, sem "NAO diga"', r2);
    ok(/MarcarVisita/.test(r2) && /NAO ofereca outros horarios/.test(r2), 'instrucao manda manter a visita', r2);
    ok(s2.eventos.length === 1, 'continua 1 evento so na agenda', s2.eventos);
  });
  await teste('K02 Mesmo lead, telefone em outro formato ((00) 95556-1002 x 5500955561002)', async () => {
    const phone = '5500955561002';
    await seed({ eventos: [ev('Visita - Alinne - Enfermagem', 'Alinne - Tel: 5500955561002 - Enfermagem - manha')] });
    const { s, result } = await criar(phone, 'Alinne, (00) 95556-1002, Enfermagem, manha');
    ok(jaExistia(result), 'reconhecido como a mesma pessoa', result);
    ok(s.eventos.length === 1, 'nenhum evento novo', s.eventos);
  });
  await teste('K03 Mesmo lead, com e sem o nono digito (00 5556-1003 x 00 95556-1003)', async () => {
    const phone = '5500955561003';
    await seed({ eventos: [ev('Visita - X', 'X, 00 5556-1003')] });
    const { s, result } = await criar(phone, 'X, 00 95556-1003');
    ok(jaExistia(result), 'reconhecido', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K04 Outro lead no mesmo horario -> continua "ocupado" (comportamento de hoje)', async () => {
    await seed({ eventos: [ev('Visita - Maria - Radiologia', 'Maria, 5500955569999, Radiologia')] });
    const { s, result } = await criar('5500955561004', 'Alinne, 5500955561004, Enfermagem');
    ok(ocupado(result), 'recusado como ocupado', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K05 Evento sem telefone (bloqueio manual da equipe) -> "ocupado"', async () => {
    await seed({ eventos: [ev('Reuniao pedagogica', 'sala 2')] });
    const { s, result } = await criar('5500955561005', 'Alinne, 5500955561005, Enfermagem');
    ok(ocupado(result), 'recusado como ocupado', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K06 Pedido sem telefone, evento de mesmo titulo -> "ocupado" (sem telefone a trava nao age)', async () => {
    await seed({ eventos: [ev('Visita - Alinne - Enfermagem', 'Alinne, 5500955561006, Enfermagem')] });
    const { s, result } = await criar('5500955561006', 'Alinne, Enfermagem, manha');
    ok(ocupado(result), 'igual a hoje', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K07 Mesmo lead, mas o evento dele comeca em outro horario e sobrepoe (09:45) -> "ocupado"', async () => {
    await seed({ eventos: [ev('Visita - Alinne', 'Alinne, 5500955561007', '09:45', '10:15')] });
    const { s, result } = await criar('5500955561007', 'Alinne, 5500955561007');
    ok(ocupado(result), 'so reconhece quando e exatamente o mesmo horario', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K08 Horario com evento de outra pessoa E o do proprio lead -> confirma o do lead', async () => {
    await seed({ eventos: [ev('Visita - Maria', 'Maria, 5500955569998'), ev('Visita - Alinne', 'Alinne, 5500955561008')] });
    const { s, result } = await criar('5500955561008', 'Alinne, 5500955561008');
    ok(jaExistia(result), 'reconhecido', result);
    ok(s.eventos.length === 2, 'nenhum evento novo');
  });
  await teste('K09 Evento do lead CANCELADO no mesmo horario -> cria normalmente', async () => {
    await seed({ eventos: [ev('Visita - Alinne', 'Alinne, 5500955561009', '10:00', '10:30', { status: 'cancelled' })] });
    const { s, result } = await criar('5500955561009', 'Alinne, 5500955561009');
    ok(/ok\\*"\s*:\s*true/.test(result) && !/ja_existia/.test(result), 'criado (cancelado nao conta)', result);
    ok(s.eventos.length === 2, 'evento novo criado', s.eventos);
  });
  await teste('K10 Numeros que nao sao telefone (data, hora, ano) nao enganam a trava', async () => {
    await seed({ eventos: [ev('Visita - Joao', `Joao, visita ${d.split('-').reverse().join('/')} 10:00, turma 2026 2027`)] });
    const { s, result } = await criar('5500955561010', 'Alinne, 5500955561010');
    ok(ocupado(result), 'ocupado', result);
    ok(s.eventos.length === 1, 'nenhum evento novo');
  });
  await teste('K11 Mesmo lead pedindo OUTRO horario livre -> cria (a trava nao bloqueia remarcacao)', async () => {
    await seed({ eventos: [ev('Visita - Alinne', 'Alinne, 5500955561011')] });
    const { s, result } = await criar('5500955561011', 'Alinne, 5500955561011', 'Visita - Alinne', '14:00');
    ok(/ok\\*"\s*:\s*true/.test(result) && !/ja_existia/.test(result), 'criado', result);
    if (process.env.REMARCACAO) ok(s.eventos.length === 1 && s.eventos[0].start.dateTime.includes('T14:00'), 'com a remarcacao: a antiga sai, fica so a nova', s.eventos);
    else ok(s.eventos.length === 2, '2 eventos (limite conhecido: remarcacao, pendencia 12)', s.eventos);
  });
}

// Proposta "remarcacao": ao criar a visita nova, as outras visitas futuras da mesma pessoa saem da agenda.
async function suiteRemarcacao() {
  const d = diaUtil(3), d2 = diaUtil(5);
  const ev = (dia, summary, description, hi, hf, extra = {}) =>
    ({ summary, description, start: { dateTime: `${dia}T${hi}:00-03:00` }, end: { dateTime: `${dia}T${hf}:00-03:00` }, ...extra });
  const criarMsg = (dia, hora, descricao, titulo = 'Visita - Graciele - Enfermagem') =>
    `[[TOOL:CriarVisita ${JSON.stringify({ inicio: `${dia}T${hora}:00.000-03:00`, titulo, descricao })}]]`;
  const okTrue = (r) => /ok\\*"\s*:\s*true/.test(r);
  const ultimoResultado = (s) => [...s.llm].reverse().find((l) => l.toolResult !== undefined)?.toolResult;
  const horas = (s) => s.eventos.map((e) => e.start.dateTime).sort();

  await teste('M01 Remarcacao real: tinha visita em outro dia -> cria a nova e cancela a antiga', async () => {
    const phone = '5500955571001', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - Graciele - Enfermagem', 'Graciele, 5500955571001, Enfermagem', '16:00', '16:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571001, Enfermagem') }));
    const s = await esperarResposta(jid); const r = ultimoResultado(s);
    ok(okTrue(r), 'ok=true', r);
    ok(s.eventos.length === 1 && s.eventos[0].start.dateTime.startsWith(`${d2}T11:00`), 'agenda: so a visita nova', s.eventos);
    ok(/cancelada automaticamente/.test(r) && /Nao chame DeletarEvento/.test(r) && /MarcarVisita/.test(r), 'agente avisado da troca', r);
  });
  await teste('M02 Caso Adrielle: 9:00, depois 9:30, depois 10:00 -> agenda termina com 1 evento (o ultimo)', async () => {
    const phone = '5500955571002', jid = phone + '@s.whatsapp.net', desc = 'Adrielle, 5500955571002, Radiologia';
    let n = 0;
    for (const h of ['09:00', '09:30', '10:00']) {
      await enviar(payload({ phone, texto: criarMsg(d, h, desc, 'Visita - Adrielle - Radiologia') }));
      n++; await esperarResposta(jid, { min: n }); await sleep(2000);
    }
    const s = await estado();
    ok(s.llm.filter((l) => l.toolResult !== undefined).length === 3, 'tres chamadas', s.llm.map((l) => l.respondeu));
    ok(s.eventos.length === 1 && s.eventos[0].start.dateTime.startsWith(`${d}T10:00`), 'so o das 10:00 ficou', horas(s));
  });
  await teste('M03 Visita futura de OUTRA pessoa nao e tocada', async () => {
    const phone = '5500955571003', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - Maria - X', 'Maria, 5500955579999', '16:00', '16:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571003') }));
    const s = await esperarResposta(jid);
    ok(okTrue(ultimoResultado(s)) && s.eventos.length === 2, 'as duas ficam', horas(s));
    ok(!/cancelada automaticamente/.test(ultimoResultado(s)), 'nada cancelado');
  });
  await teste('M04 Evento da mesma pessoa que NAO e visita (ex.: matricula) nao e tocado', async () => {
    const phone = '5500955571004', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Matricula - Graciele', 'Graciele, 5500955571004', '16:00', '16:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571004') }));
    const s = await esperarResposta(jid);
    ok(s.eventos.length === 2, 'os dois ficam', horas(s));
  });
  await teste('M05 Pedido sem telefone: cria e nao cancela nada (comportamento de hoje)', async () => {
    const phone = '5500955571005', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - Graciele - Enfermagem', 'Graciele, 5500955571005', '16:00', '16:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, Enfermagem') }));
    const s = await esperarResposta(jid);
    ok(okTrue(ultimoResultado(s)) && s.eventos.length === 2, 'cria e mantem a antiga', horas(s));
  });
  await teste('M06 Horario novo ocupado por outra pessoa: nao cria e NAO cancela a antiga', async () => {
    const phone = '5500955571006', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - Graciele', 'Graciele, 5500955571006', '16:00', '16:30'),
                           ev(d2, 'Visita - Maria', 'Maria, 5500955579998', '11:00', '11:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571006') }));
    const s = await esperarResposta(jid);
    ok(/acabou de ser ocupado/.test(ultimoResultado(s)), 'ocupado', ultimoResultado(s));
    ok(s.eventos.length === 2, 'a visita antiga da pessoa continua', horas(s));
  });
  await teste('M07 Mesma pessoa, mesmo horario (trava): nao cria e nao cancela', async () => {
    const phone = '5500955571007', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d2, 'Visita - Graciele', 'Graciele, 5500955571007', '11:00', '11:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571007') }));
    const s = await esperarResposta(jid);
    ok(/ja_existia/.test(ultimoResultado(s)) && s.eventos.length === 1, 'ja existia, 1 evento', ultimoResultado(s));
  });
  await teste('M08 Falha ao apagar a antiga: a nova fica, a resposta e ok e o agente recebe o ID para apagar', async () => {
    const phone = '5500955571008', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - Graciele', 'Graciele, 5500955571008', '16:00', '16:30', { naoApagar: true })] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'Graciele, 5500955571008') }));
    const s = await esperarResposta(jid); const r = ultimoResultado(s);
    ok(okTrue(r) && s.eventos.length === 2, 'nova criada, antiga ficou (falha simulada)', horas(s));
    ok(/DeletarEvento com Event_ID = ev1/.test(r) && !/cancelada automaticamente/.test(r), 'agente recebe o ID da antiga', r);
  });
  await teste('M09 Duas visitas antigas da mesma pessoa: as duas saem', async () => {
    const phone = '5500955571009', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - G', 'G, 5500955571009', '09:00', '09:30'), ev(d, 'Visita - G', 'G, (00) 95557-1009', '16:00', '16:30')] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'G, 5500955571009') }));
    const s = await esperarResposta(jid);
    ok(s.eventos.length === 1 && s.eventos[0].start.dateTime.startsWith(`${d2}T11:00`), 'so a nova', horas(s));
  });
  await teste('M10 Visita antiga CANCELADA no Google nao entra na conta', async () => {
    const phone = '5500955571010', jid = phone + '@s.whatsapp.net';
    await seed({ eventos: [ev(d, 'Visita - G', 'G, 5500955571010', '16:00', '16:30', { status: 'cancelled' })] });
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'G, 5500955571010') }));
    const s = await esperarResposta(jid); const r = ultimoResultado(s);
    ok(okTrue(r) && !/cancelada automaticamente/.test(r) && !/DeletarEvento/.test(r), 'cria sem mexer em nada', r);
  });
  await teste('M11 Visita nova sem nenhuma antiga: resposta igual a de hoje', async () => {
    const phone = '5500955571011', jid = phone + '@s.whatsapp.net';
    await enviar(payload({ phone, texto: criarMsg(d2, '11:00', 'G, 5500955571011') }));
    const s = await esperarResposta(jid); const r = ultimoResultado(s);
    ok(okTrue(r) && s.eventos.length === 1, 'criada', r);
    ok(/Visita criada com sucesso\. Agora chame MarcarVisita passando data_visita = [^.]+\.\d+-03:00\. Depois envie o resumo/.test(r.replace(/\\/g, '')), 'mesma instrucao de antes', r);
  });
}

(async () => {
  const suite = process.argv[2] || 'fluxo';
  if (suite === 'fluxo') await suiteFluxo();
  else if (suite === 'recesso-23') await suiteRecesso('2026-12-23 10:00', {
    dias: ['2026-12-23', '2026-12-28', '2026-12-29'], // teto de 8 opcoes, 3 por dia (3+3+2),
    criar: [['2026-12-24T09:00:00.000-03:00', false], ['2026-12-27T10:00:00.000-03:00', false],
            ['2026-12-28T09:00:00.000-03:00', true], ['2026-12-31T09:00:00.000-03:00', false],
            ['2027-01-04T09:00:00.000-03:00', true]] });
  else if (suite === 'recesso-30') await suiteRecesso('2026-12-30 18:00', {
    dias: ['2026-12-30', '2027-01-04', '2027-01-05', '2027-01-06'], // relogio ja passou das 18:00: so 19:30 no dia 30 (1+3+3+1)
    criar: [['2027-01-02T09:00:00.000-03:00', false], ['2027-01-04T08:00:00.000-03:00', true]] });
  else if (suite === 'followup') await suiteFollowup();
  else if (suite === 'visita') await suiteVisita();
  else if (suite === 'trava') await suiteTrava();
  else if (suite === 'remarcacao') await suiteRemarcacao();
  const fs = require('fs');
  fs.mkdirSync('/tmp/resultados-teste', { recursive: true });
  fs.writeFileSync(`/tmp/resultados-teste/${suite}.json`, JSON.stringify(resultados, null, 1));
  const f = resultados.filter((r) => !r.ok).length;
  console.log(`\n${suite}: ${resultados.length - f}/${resultados.length} passaram`);
  process.exit(f ? 1 : 0);
})();
