# O ritmo das chamadas ao MedX, e o setor que não traz consultas

**Data:** 2026-12-02 · **Estado:** aceita

## Contexto

Em produção, duas clínicas com o MedX conectado não recebiam a agenda.

- **Dr. Alyson:** 217 rodadas sem erro, todas lendo zero consultas. A sugestão de setor pelo nome escolheu "FILIAL - SCC". O setor existe no MedX, mas ninguém agenda nele: as 505 consultas dos 14 dias seguintes estavam no setor "Clínica". Não apareceu aviso nenhum.
- **Leitura real com o setor certo:** rodamos a leitura contra o MedX real no setor certo, sem gravar nada. A agenda (825 consultas, 9 páginas) passou inteira pelo contrato. Na 23ª busca de telefone, o MedX respondeu 429 (limite de chamadas).
  - O 429 derrubava a rodada inteira, e a rodada seguinte refazia as mesmas chamadas. A agenda nunca viraria cartão.
  - Pelas leituras, o limite gira em torno de 30 chamadas seguidas.
- **Núcleo GA:** nenhum status contava como cancelado. Uma desmarcação no MedX nunca viraria "Desmarcou" na FIR.

## Decisão

1. **O leitor tem ritmo (`RITMO_DO_MEDX`).** Ele deixa 1 s entre as chamadas. No 429, espera o `Retry-After` (ou 20 s, com teto de 60 s) e tenta de novo, até 3 vezes. O worker liga o ritmo, e os testes ficam sem ele. O transporte só leva o `Retry-After` adiante, sem dormir.
2. **A lista da agenda continua tudo-ou-nada (B.2).** A busca de telefone e a confirmação por id passam a ser adiáveis.
   - Se o limite volta depois das tentativas, a rodada para de perguntar e grava o que já tem.
   - O resto fica para o próximo ciclo, como já acontecia com o teto de contatos.
   - Os telefones são buscados da consulta mais próxima para a mais distante.
   - O teto sobe de 50 para 150 por ciclo: com o ritmo, a rodada cabe em ~3 min.
3. **A FIR não sonda os outros setores para dizer qual tem consultas.** A autorização do titular vale só para o setor escolhido, e o teste de conexão nunca lê agendamento (spec `integracao-medx`).
   - O painel avisa quando o setor ligado leu zero em 4 leituras seguidas sem erro, e manda conferir no MedX e trocar no passo 5.
   - O texto da sugestão por nome passa a dizer que o setor com o nome certo pode estar vazio.
4. **O passo 8 ganha padrão.** Com o passo 8 vazio, o teste de conexão marca os status cujo nome é de desmarcação ("Desmarcado", "Cancelado..."). O que o superadmin escolheu nunca é trocado. A migration 0124 dá ao worker a coluna.
5. **Uma linha de estado no topo da tela de Integrações** diz o que está lendo e, do que não está, o que falta e em que passo.

## Consequências

- Uma rodada grande demora mais (minutos, não segundos), e o worker roda uma por vez. O "Testar conexão" pode esperar o fim de uma rodada em curso.
- Uma agenda grande enche em algumas rodadas, das consultas mais próximas para as mais distantes, em vez de nunca encher.
- Medido contra o MedX real do Dr. Alyson, com o ritmo: 825 consultas lidas em 59 s, 50 contatos buscados (o teto de então), sem 429.
