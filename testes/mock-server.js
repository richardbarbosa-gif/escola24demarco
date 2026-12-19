// Mock dos serviços externos do agente 24 de Março, para testes locais.
// Simula: Evolution API, Supabase (PostgREST), OpenRouter (LLM roteirizado),
// Gemini (transcrição), Google Calendar (via HTTP) e Telegram.
// Nada sai para a internet. Estado em memória, inspecionável em GET /__state.
const http = require('http');
const { URL } = require('url');

const PORT = Number(process.env.MOCK_PORT || 9000);
let state;
const reset = () => {
  state = {
    evolution: [],      // { tipo: 'texto'|'presenca', number, text, instancia, ts }
    leads: [],          // tabela leads
    heartbeat: [],
    llm: [],            // { tools, systemTemNoRecesso, ultimaMsg, respondeu, ts }
    gemini: [],
    eventos: [],        // agenda (Google Calendar)
    telegram: [],
    desconhecidas: [],  // rotas não mapeadas (para diagnóstico)
    nextLeadId: 1,
    nextEventId: 1,
  };
};
reset();

const json = (res, code, body, headers = {}) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((ok) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b));
});
const parse = (b) => { try { return JSON.parse(b); } catch { return b; } };

// ---------- Supabase / PostgREST ----------
const SCHEMA = {
  id: 'int', message_count: 'int', followup_stage: 'int',
  aguardando_resposta: 'bool', followup_pausado: 'bool', tags: 'array',
};
const coerce = (k, v) => {
  const t = SCHEMA[k];
  if (v === null || v === undefined) return v;
  if (t === 'int') return Number(String(v).trim());
  if (t === 'bool') return typeof v === 'boolean' ? v : String(v).trim().toLowerCase() === 'true';
  if (t === 'array') {
    if (Array.isArray(v)) return v;
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : [p]; } catch { return [v]; }
  }
  return v;
};
// Filtros PostgREST. O no Supabase do n8n manda "or=(id.eq.6)" ou "and=(...)";
// o filterString manda "coluna=op.valor". Filtro nao entendido nunca casa (falha segura).
const OPS = 'eq|lt|gt|lte|gte|neq|is';
const filtros = (sp) => {
  const out = { and: [], or: [] };
  for (const [k, raw] of sp.entries()) {
    if (['select', 'limit', 'offset', 'order'].includes(k)) continue;
    if (k === 'and' || k === 'or') {
      for (const parte of raw.replace(/^\(|\)$/g, '').split(',')) {
        const mm = new RegExp(`^([^.]+)\\.(${OPS})\\.(.*)$`).exec(parte);
        out[k].push(mm ? [mm[1], mm[2], decodeURIComponent(mm[3])] : ['__invalido__', 'eq', parte]);
      }
      continue;
    }
    const m = new RegExp(`^(${OPS})\\.(.*)$`).exec(raw);
    out.and.push(m ? [k, m[1], decodeURIComponent(m[2])] : ['__invalido__', 'eq', raw]);
  }
  return out;
};
const cond = (row, [k, op, val]) => {
  const v = row[k];
  const cv = SCHEMA[k] ? coerce(k, val) : val;
  switch (op) {
    case 'eq': return String(v) === String(cv);
    case 'neq': return String(v) !== String(cv);
    case 'lt': return Number(v) < Number(cv);
    case 'gt': return Number(v) > Number(cv);
    case 'lte': return Number(v) <= Number(cv);
    case 'gte': return Number(v) >= Number(cv);
    case 'is': return cv === 'null' ? v == null : String(v) === cv;
    default: return false;
  }
};
const casa = (row, fs) => fs.and.every((c) => cond(row, c)) && (fs.or.length === 0 || fs.or.some((c) => cond(row, c)));
function supabase(req, res, url, body) {
  if (process.env.MOCK_DEBUG) console.log(req.method, decodeURIComponent(url.pathname + url.search));
  const tabela = url.pathname.replace(/^\/supabase\/rest\/v1\//, '');
  if (tabela.startsWith('rpc/')) return json(res, 200, []); // match_documents: base vazia
  const fs = filtros(url.searchParams);
  if (tabela === 'heartbeat') { state.heartbeat.push(body); return json(res, 201, [body]); }
  if (tabela !== 'leads') return json(res, 200, []);
  // telefone gatilho de falha: simula o Supabase fora do ar (testa o Monitor de Erros)
  if (url.search.includes('5500900000500')) return json(res, 500, { message: 'falha simulada' });
  if (req.method === 'GET') return json(res, 200, state.leads.filter((r) => casa(r, fs)));
  if (req.method === 'POST') {
    const rows = (Array.isArray(body) ? body : [body]).map((r) => {
      const row = { id: state.nextLeadId++, created_at: new Date().toISOString(), tags: [],
        aguardando_resposta: false, followup_stage: 0, followup_pausado: false, message_count: 0 };
      for (const [k, v] of Object.entries(r)) row[k] = coerce(k, v);
      state.leads.push(row); return row;
    });
    return json(res, 201, rows);
  }
  if (req.method === 'PATCH') {
    const alvo = state.leads.filter((r) => casa(r, fs));
    for (const r of alvo) for (const [k, v] of Object.entries(body)) r[k] = coerce(k, v);
    return json(res, 200, alvo);
  }
  if (req.method === 'DELETE') {
    const antes = state.leads.length;
    state.leads = state.leads.filter((r) => !casa(r, fs));
    return json(res, 200, { removidos: antes - state.leads.length });
  }
  return json(res, 405, {});
}

// ---------- OpenRouter (LLM roteirizado) ----------
// A mensagem de teste controla o "modelo":
//   [[TOOL:Nome {"arg":"valor"}]]  -> o modelo chama essa ferramenta
//   [[THINK]]                      -> o modelo devolve só raciocínio vazado (aciona o reparo)
//   qualquer outro texto           -> resposta em 2 parágrafos ecoando a mensagem
const textoDe = (c) => (typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((p) => p.text || '').join(' ') : String(c ?? ''));
function llm(req, res, body) {
  const msgs = body.messages || [];
  const tools = (body.tools || []).map((t) => t.function?.name).filter(Boolean);
  const system = textoDe(msgs.find((m) => m.role === 'system')?.content);
  const ultima = msgs[msgs.length - 1] || {};
  const ultimaUser = [...msgs].reverse().find((m) => m.role === 'user');
  const reg = { ts: Date.now(), tools, systemTemNoRecesso: system.includes('RECESSO DE FIM DE ANO'),
    systemLen: system.length, visitaLinha: (system.match(/Visita registrada no sistema:[^\n]*/) || [''])[0], temRegraVisita: system.includes('VISITA JÁ REGISTRADA'), ultimaMsg: textoDe(ultimaUser?.content).slice(0, 300) };
  let resposta;
  const allText = msgs.map((m) => textoDe(m.content)).join('\n');
  if (allText.includes('Rascunho:') && !tools.length) {
    resposta = { content: 'Oi! Me conta qual curso te interessa que eu te explico tudo.' };
  } else if (ultima.role === 'tool') {
    reg.toolResult = textoDe(ultima.content);
    resposta = { content: 'RESULTADO_FERRAMENTA ' + textoDe(ultima.content).slice(0, 1500) };
  } else {
    const t = textoDe(ultimaUser?.content);
    const m = /\[\[TOOL:([A-Za-z_]+)\s*(\{.*?\})?\]\]/.exec(t);
    if (m) {
      const nome = tools.find((x) => x.toLowerCase().includes(m[1].toLowerCase())) || m[1];
      resposta = { tool_calls: [{ id: 'call_' + Date.now(), type: 'function',
        function: { name: nome, arguments: m[2] || '{}' } }] };
    } else if (t.includes('[[THINK]]')) {
      resposta = { content: '<thinking>a pessoa disse algo e vou responder de forma simpatica</thinking>' };
    } else {
      resposta = { content: `Oi! Recebi sua mensagem: ${t.split('\n').pop().slice(0, 120)}\n\nMe conta mais sobre o curso que te interessa?` };
    }
  }
  reg.respondeu = resposta.tool_calls ? 'tool:' + resposta.tool_calls[0].function.name : 'texto';
  state.llm.push(reg);
  const id = 'chatcmpl-' + Date.now();
  const finish = resposta.tool_calls ? 'tool_calls' : 'stop';
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, fr = null) => res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason: fr }] }) + '\n\n');
    if (resposta.tool_calls) chunk({ role: 'assistant', tool_calls: resposta.tool_calls.map((c, i) => ({ index: i, ...c })) });
    else chunk({ role: 'assistant', content: resposta.content });
    chunk({}, finish);
    res.write('data: [DONE]\n\n'); return res.end();
  }
  return json(res, 200, { id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model,
    choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: resposta.content ?? null,
      ...(resposta.tool_calls ? { tool_calls: resposta.tool_calls } : {}) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
}

// ---------- Gemini (transcrição de áudio) ----------
function gemini(req, res, url, body) {
  state.gemini.push({ path: url.pathname, method: req.method });
  if (url.pathname.includes('/upload/')) {
    if (req.headers['x-goog-upload-command']?.includes('start') || url.searchParams.get('uploadType') === 'resumable')
      return json(res, 200, {}, { 'x-goog-upload-url': `http://localhost:${PORT}/gemini/upload-session`, 'x-goog-upload-status': 'active' });
    return json(res, 200, { file: { name: 'files/audio-teste', uri: `http://localhost:${PORT}/gemini/v1beta/files/audio-teste`, mimeType: 'audio/ogg', state: 'ACTIVE' } });
  }
  if (url.pathname.includes('upload-session'))
    return json(res, 200, { file: { name: 'files/audio-teste', uri: `http://localhost:${PORT}/gemini/v1beta/files/audio-teste`, mimeType: 'audio/ogg', state: 'ACTIVE' } }, { 'x-goog-upload-status': 'final' });
  if (/\/files\//.test(url.pathname)) return json(res, 200, { name: 'files/audio-teste', uri: '', mimeType: 'audio/ogg', state: 'ACTIVE' });
  if (url.pathname.includes(':generateContent'))
    return json(res, 200, { candidates: [{ content: { role: 'model', parts: [{ text: 'TRANSCRICAO_MOCK quero saber do curso de enfermagem' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
  return json(res, 200, {});
}

// ---------- Google Calendar (agenda da escola) ----------
function gcal(req, res, url, body) {
  if (req.method === 'GET') {
    const tMin = url.searchParams.get('timeMin'), tMax = url.searchParams.get('timeMax');
    const ini = tMin ? new Date(tMin) : new Date(0), fim = tMax ? new Date(tMax) : new Date(8.64e15);
    return json(res, 200, state.eventos.filter((e) => {
      const s = new Date(e.start.dateTime || e.start.date + 'T00:00:00-03:00');
      const f = new Date(e.end?.dateTime || (e.end?.date || e.start.date) + 'T23:59:59-03:00');
      return s < fim && f > ini;
    }));
  }
  if (req.method === 'POST') {
    const ev = { id: 'ev' + state.nextEventId++, status: 'confirmed', summary: body.summary, description: body.description,
      start: { dateTime: body.start }, end: { dateTime: body.end } };
    state.eventos.push(ev); return json(res, 200, ev);
  }
  if (req.method === 'DELETE') {
    const id = decodeURIComponent(url.pathname.split('/').pop());
    if (state.eventos.some((e) => e.id === id && e.naoApagar)) return json(res, 500, { error: { code: 500, message: 'falha simulada' } });
    const antes = state.eventos.length;
    state.eventos = state.eventos.filter((e) => e.id !== id);
    return antes === state.eventos.length ? json(res, 404, { error: { code: 404, message: 'Not Found' } }) : (res.writeHead(204), res.end());
  }
  return json(res, 405, {});
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const raw = await readBody(req);
  const body = parse(raw);
  const p = url.pathname;
  try {
    if (p === '/__state') return json(res, 200, state);
    if (p === '/__reset') { reset(); return json(res, 200, { ok: true }); }
    if (p === '/__seed' && req.method === 'POST') {
      for (const l of body.leads || []) state.leads.push({ id: state.nextLeadId++, created_at: new Date().toISOString(),
        tags: [], aguardando_resposta: false, followup_stage: 0, followup_pausado: false, message_count: 1, ...l });
      for (const e of body.eventos || []) state.eventos.push({ id: 'ev' + state.nextEventId++, status: 'confirmed', ...e });
      return json(res, 200, { ok: true });
    }
    if (p.startsWith('/evolution/')) {
      const inst = decodeURIComponent(p.split('/').pop());
      if (p.includes('/message/sendText/')) state.evolution.push({ tipo: 'texto', number: body.number, text: body.text, instancia: inst, ts: Date.now() });
      else if (p.includes('/chat/sendPresence/')) state.evolution.push({ tipo: 'presenca', number: body.number, instancia: inst, ts: Date.now() });
      else state.desconhecidas.push({ m: req.method, p });
      return json(res, 201, { key: { id: 'MOCK' + Date.now(), remoteJid: body.number, fromMe: true }, status: 'PENDING' });
    }
    if (p.startsWith('/supabase/')) return supabase(req, res, url, body);
    if (p.startsWith('/openrouter/')) return llm(req, res, body);
    if (p.startsWith('/gemini/')) return gemini(req, res, url, body);
    if (p.startsWith('/gcal/')) return gcal(req, res, url, body);
    if (p.startsWith('/telegram/')) { state.telegram.push({ text: body.text, chat_id: body.chat_id }); return json(res, 200, { ok: true, result: { message_id: 1, text: body.text } }); }
    state.desconhecidas.push({ m: req.method, p });
    return json(res, 404, { erro: 'rota nao mapeada no mock', p });
  } catch (e) {
    state.desconhecidas.push({ m: req.method, p, erro: String(e) });
    return json(res, 500, { erro: String(e) });
  }
}).listen(PORT, () => console.log('mock ouvindo na porta', PORT));
