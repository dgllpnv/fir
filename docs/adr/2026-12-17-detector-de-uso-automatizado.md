# Detector de uso automatizado

**Data:** 2026-12-17 · **Estado:** aceita · **Decisão do dono do produto**

## Contexto

Os logs de produção de 16–17/12 mostraram duas rajadas numa clínica, do mesmo
login, sem nenhuma leitura de tela entre as chamadas:

- 207 itens de estoque alterados em 2 minutos;
- 30 exclusões de tarefa em 5 s e 387 transferências: 210 num minuto e, depois do 429 do freio
  do fluxo, 30 por minuto cravados.

Não há transferência nem exclusão em lote na tela. É script no Console ou agente de IA no
navegador, usando a sessão da pessoa.

Esse uso não tem como ser bloqueado na origem. A chamada é idêntica à da tela: mesma sessão,
mesmo caminho `/api/v1/...`. Cabeçalho secreto e detecção de DevTools são contornados em
minutos.

## Decisão

Um guard global (`apps/api/src/seguranca/automacao.guard.ts`) conta as escritas de cada
pessoa nas rotas de clínica. A lógica pura e testável fica em `detector-de-automacao.ts`.

1. **Mais de 30 escritas em 30 s, ou mais de 8 exclusões em 10 s:** as escritas da pessoa
   ficam pausadas por 15 min. A leitura segue.
   - Folga de quase 3× sobre o pico medido de uso real: 11 escritas em 30 s e 5 exclusões em
     10 s.
2. **3ª detecção do mesmo IP em 24 h:** as escritas daquele IP ficam restritas por 60 min,
   para todas as pessoas.
   - Numa clínica a recepção inteira costuma sair pelo mesmo IP. Por isso este degrau só vem
     com persistência, e só para escrita.
3. **Resposta 429** com `codigo` `USO_AUTOMATIZADO` ou `IP_RESTRITO` e a frase:
   - "Por questões de segurança, o uso de scripts e similares é restrito…";
   - a frase avisa que o IP será restringido se houver persistência.
   - A tela mostra a frase fixa no topo (`AvisoDeAutomacao`, no layout raiz) e no Console do
     navegador.
   - A mesma frase vai para o log da API, uma linha por degrau disparado, com a clínica, o
     início do id da pessoa e o IP mascarado (regra 21).
4. **Os números são configuráveis por ambiente:** `AUTOMACAO_*`.

### Desbloqueio

Pedido do dono: desbloquear tem de ser tão fácil quanto bloquear, e **fora do painel do superadmin**. É por linha de comando, no servidor:

```
docker exec firmaregestao-api-1 node desbloquear.js          # lista (id, pessoa ou IP mascarado, clínica, minutos)
docker exec firmaregestao-api-1 node desbloquear.js <id>     # libera um
docker exec firmaregestao-api-1 node desbloquear.js todos    # libera todos
```

Sem rota HTTP: o repositório é público, então um caminho "secreto" no código não é segredo, e rota a mais é superfície a mais. O comando grava um pedido em `/tmp/fir-desbloqueio/` e manda `SIGUSR2` ao processo da API, que responde na mesma pasta (`src/seguranca/canal-de-desbloqueio.ts`). Só quem tem `docker exec` no servidor alcança. Liberar zera também as contagens (a pessoa volta sem a rajada herdada; o IP, sem detecções) e vai para o log da API. Reiniciar a API também libera tudo.

## Consequências

- Em memória e por processo, como o limite de login: reiniciar a API zera pausas e
  restrições, e duas réplicas dobrariam os limites. É atrito com aviso e registro, não
  firewall.
- Um agente que clica devagar, no ritmo de uma pessoa, passa. Ele também não faz estrago em
  massa, que é o risco que esta ADR trata.
- Pendente: a clínica tinha uma necessidade real, passar as tarefas de quem saiu. Sem uma
  "transferir todas as tarefas de uma pessoa", a próxima tentativa tende a ser um script mais
  lento.
