# Agente de IA: Colégio 24 de Março

Backup e documentação do agente de WhatsApp (persona "Ana Beatriz") do Colégio 24 de Março. **A fonte da verdade é o n8n; este repositório é cópia sanitizada.**

- **Tudo sobre o projeto:** [`CLAUDE.md`](CLAUDE.md) (arquitetura, workflows, incidentes, pendências, procedimentos).
- **Workflows sanitizados:** [`n8n/workflows/`](n8n/workflows/)
- **Mudanças propostas/aplicadas:** [`n8n/mudancas/`](n8n/mudancas/)
- **Compose da Evolution:** [`evolution/docker-compose.yml`](evolution/docker-compose.yml)
- **Ambiente de teste local:** [`testes/`](testes/) (rodar antes de qualquer mudança no n8n)

## Lições que já custaram caro

1. **Evolution v2.3.7 derrubava o socket a cada ~50 min** e o agente parava de receber. Correção: v2.3.8 (dez/2026).
2. **Redeploy da Evolution muda a porta do host.** O compose usa `ports: - "8080"`, e o Docker sorteia uma porta nova a cada recriação (`32669` → `32770` em 17/12/2026). A credencial do n8n em `IP:porta` quebrou: o agente recebia e não respondia. **Depois de todo redeploy, conferir a credencial Evolution no n8n**, ou melhor, apontá-la para o domínio HTTPS do Traefik, que não muda.
3. **Despublicar tudo para manutenção também desliga o Keep Alive**, e o Supabase gratuito pausa com 7 dias sem atividade. Republicar tudo ao terminar.

> Repositório público: nunca commitar apikey, token, telefone, path de webhook/MCP ou `pinData`.
