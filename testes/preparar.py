"""Gera as copias de TESTE dos workflows e as credenciais falsas.

Uso: python3 -I testes/preparar.py <saida> [pasta-dos-workflows]
(sem a pasta, usa n8n/workflows; com ela, testa uma proposta antes de aplicar)

Adapta so o que e infraestrutura (nada de logica):
  - placeholders REDACTED-* -> paths de teste locais
  - endpoint do MCP -> http://localhost:5678/mcp/teste-mcp
  - os 3 nos Google Calendar do Agenda Visitas e o "Deletar Evento" do MCP Tools
    viram HTTP Request para o mock (OAuth do Google nao roda offline).
    Mesmo nome, mesma posicao, mesmo alwaysOutputData: os Code nodes seguintes
    recebem itens no mesmo formato da API do Google (start/end/status).
  - blocklist: a 1a posicao recebe o numero de teste BLOQUEADO
  - numero da equipe no Atendimento Humano -> numero ficticio
Credenciais: mesmos IDs do export, apontando para o mock em localhost:9000.
"""
import json, os, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[2] if len(sys.argv) > 2 else os.path.join(REPO, 'n8n', 'workflows')
OUT = sys.argv[1]
MOCK = 'http://localhost:9000'

NUM_BLOQUEADO = '5500900000009'
NUM_EQUIPE = '5500900000001'
TOKEN_MCP = 'token-teste-mcp'

os.makedirs(os.path.join(OUT, 'workflows'), exist_ok=True)

def http_node(base, method, url, query=None, body=None):
    p = {'method': method, 'url': url, 'options': {}}
    if query:
        p['sendQuery'] = True
        p['queryParameters'] = {'parameters': [{'name': k, 'value': v} for k, v in query.items()]}
    if body:
        p['sendBody'] = True
        p['specifyBody'] = 'json'
        p['jsonBody'] = body
    n = {k: v for k, v in base.items() if k in ('id', 'name', 'position', 'alwaysOutputData', 'onError')}
    n.update({'type': 'n8n-nodes-base.httpRequest', 'typeVersion': 4.2, 'parameters': p})
    return n

for f in sorted(os.listdir(SRC)):
    raw = open(os.path.join(SRC, f), encoding='utf-8').read()
    raw = raw.replace('https://n8n.escola24demarco.tech/mcp/REDACTED-MCP-PATH', 'http://localhost:5678/mcp/teste-mcp')
    raw = raw.replace('REDACTED-MCP-PATH', 'teste-mcp')
    raw = raw.replace('REDACTED-WEBHOOK-PATH', 'teste-atendente')
    raw = raw.replace('REDACTED-TELEGRAM-CHAT-ID', '999')
    w = json.loads(raw)
    nodes = []
    for n in w['nodes']:
        nm = n['name']
        if nm == 'Dados':
            for a in n['parameters']['assignments']['assignments']:
                if a['name'] == 'blocklist':
                    a['value'] = a['value'].replace('55XXXXXXXXXXX', NUM_BLOQUEADO, 1)
        if nm == 'Avisar Humano':
            n['parameters']['remoteJid'] = NUM_EQUIPE + '@s.whatsapp.net'
        if n['type'] == 'n8n-nodes-base.googleCalendar':
            if nm in ('Buscar Ocupados', 'Buscar Conflito'):
                # mesma janela (timeMin/timeMax) que o no real usa
                n = http_node(n, 'GET', MOCK + '/gcal/events',
                              {'timeMin': n['parameters']['timeMin'], 'timeMax': n['parameters']['timeMax']})
            elif nm == 'Apagar Antiga':
                n = http_node(n, 'DELETE', '=' + MOCK + '/gcal/events/{{ $json.id }}')
            elif nm == 'Criar Evento':
                v = "$('Validar Visita').first().json"
                n = http_node(n, 'POST', MOCK + '/gcal/events', body=(
                    '={{ JSON.stringify({ summary: %s.titulo, description: %s.descricao, '
                    'start: %s.inicio, end: %s.fim }) }}' % (v, v, v, v)))
            else:
                raise SystemExit('no Google Calendar inesperado: ' + nm)
        if n['type'] == 'n8n-nodes-base.googleCalendarTool':
            n = {k: v for k, v in n.items() if k in ('id', 'name', 'position')}
            n.update({'type': 'n8n-nodes-base.httpRequestTool', 'typeVersion': 4.2, 'parameters': {
                'toolDescription': 'Exclui um evento da agenda da escola pelo ID do evento.',
                'method': 'DELETE',
                'url': "=" + MOCK + "/gcal/events/{{ $fromAI('Event_ID', '', 'string') }}",
                'options': {}}})
        nodes.append(n)
    w['nodes'] = nodes
    w.pop('pinData', None)
    w['active'] = False
    json.dump(w, open(os.path.join(OUT, 'workflows', f), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

creds = [
    {'id': 'CJXqt9EUarQKjpcl', 'name': 'Postgres memoria (teste)', 'type': 'postgres',
     'data': {'host': 'localhost', 'port': 5432, 'database': 'memoria', 'user': 'n8ntest',
              'password': 'n8ntest', 'ssl': 'disable', 'allowUnauthorizedCerts': False}},
    {'id': 'rnTtdNnC9lAWRy4f', 'name': 'Supabase (mock)', 'type': 'supabaseApi',
     'data': {'host': MOCK + '/supabase', 'serviceRole': 'falso'}},
    {'id': 'uTfSHf6TVnNJURxt', 'name': 'Gemini (mock)', 'type': 'googlePalmApi',
     'data': {'host': MOCK + '/gemini', 'apiKey': 'falso'}},
    {'id': 'VTzpTRUEi8Bogdvv', 'name': 'Redis (teste)', 'type': 'redis',
     'data': {'host': 'localhost', 'port': 6379, 'database': 0, 'password': ''}},
    {'id': '4ayNWi0DrohGz5HS', 'name': 'OpenRouter (mock)', 'type': 'openRouterApi',
     'data': {'apiKey': 'falso', 'url': MOCK + '/openrouter'}},
    {'id': 'Rks6TH61Ehr4Yhdf', 'name': 'MCP Agenda 24 de Março', 'type': 'httpBearerAuth',
     'data': {'token': TOKEN_MCP}},
    {'id': 'K80xymKkbC5eitC5', 'name': 'Evolution (mock)', 'type': 'evolutionApi',
     'data': {'server-url': MOCK + '/evolution', 'apikey': 'falso'}},
    {'id': 'sGwdHCLFZI9jhBrf', 'name': 'Telegram (mock)', 'type': 'telegramApi',
     'data': {'accessToken': '123:falso', 'baseUrl': MOCK + '/telegram'}},
]
json.dump(creds, open(os.path.join(OUT, 'credenciais.json'), 'w'), ensure_ascii=False, indent=1)
print('ok', OUT)
