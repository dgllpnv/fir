# Gate de risco (números): MedX por grupo, uma clínica do MedX por clínica do FIR

**Spec sob análise:** `docs/specs/medx-o-que-e-desta-clinica.md` (rascunho de 2026-11-24).
**Revisor:** `validador-numeros`. **Data:** 2026-11-24.
**Veredito:** **reprovado até os 7 bloqueios entrarem no spec.** O desenho geral serve: filtrar por `UnidadeId` na fonte e arredondar por pagamento fecha a partição centavo a centavo. Mas, do jeito que está escrito, há quatro caminhos concretos em que o mesmo pagamento conta em duas clínicas. Há também um em que o mesmo agendamento vira cartão ativo em duas clínicas. Nenhum bloqueio muda o produto. Todos são definições que faltam no texto.

Conferido na fonte: `docs/specs/integracao-medx.md`, `docs/specs/integracao-medx-gate-numeros.md` (N-B3, A1, A5, A6, A9), `apps/api/src/integracoes/medx/faturamento-do-medx.ts`, `apps/api/src/integracoes/medx/agenda-do-medx.ts`, `apps/api/src/integracoes/faturamento-lido.ts`, `apps/api/src/financeiro/visao-do-mes.service.ts` (`medidaDoMes`, `medidaPadrao`), `apps/api/migrations/0092_integracoes_da_clinica.sql`, `apps/api/migrations/0095_faturamento_do_medx.sql` e o OpenAPI do MedX (`/financas/lancamentos`, `/financas/resumo`, `LancamentoResumoResponse`, `FinanceiroResumoGrupo`, `UsuarioAtualResponse`, `UnidadeFinanceiraResponse`).

## O que foi medido

Rodado com `tsx` contra o `packages/domain` atual (`Dinheiro.deDecimalExterno` e `totaisPorDia`). O cenário é um dia com três lançamentos de fatura na mesma conta.

| Lançamento | Unidade | Texto do MedX | Centavos (por pagamento) |
|---|---|---|---|
| 1 | 1 | `33.3350` | 3334 |
| 2 | 2 | `66.6650` | 6667 |
| 3 | sem unidade | `10.00` | 1000 |

- Clínica A (unidade 1) + clínica B (unidade 2) = **10001**. A conta inteira menos o sem unidade dá 11001 − 1000 = **10001**. A partição fecha **exatamente**, e fecha *porque* o arredondamento é por pagamento (A9).
- O exato, em dezmilésimos, é 1.000.000 nos dois lados, ou seja, R$ 100,00. O MedX, somando os próprios valores, mostra **R$ 100,00**, e a soma das clínicas no FIR dá **R$ 100,01**. Quem conferir a propriedade contra um total do próprio MedX (o `/financas/resumo`, por exemplo) vê um centavo de "diferença" que não é erro. Ver NG-6.
- A releitura "completa" do código atual, hoje (24/11/2026), começa em **2025-11-01**. A de toda hora começa em 2026-10-01 (`MESES_DA_RELEITURA = 12`, contado do dia 1º do mês corrente). **Todo dia gravado antes de 2025-11-01 nunca é relido**, nem quando a unidade troca. Ver NG-3.

O que o OpenAPI diz, e o que ele não diz:

- `/financas/lancamentos` tem o parâmetro `UnidadeId` (int64) **sem nenhuma descrição**. Nada diz que ele filtra pelo campo `unidade` do lançamento, e não pela unidade da fatura. Também não diz se um parâmetro desconhecido ou mal escrito é ignorado em silêncio.
- `LancamentoResumoResponse.unidade` é `ReferenciaFinanceiraResponse` (`id` int64 não nulo, `nome`). O `$ref` **não** é marcado `nullable`. O contrato não diz como vem o lançamento "sem unidade".
- No `/financas/resumo`, `UnidadeId` "aceita valores negativos, mas não zero". **Id negativo é unidade válida.** "Sem unidade" não pode ser detectado por `id <= 0`.
- O `/financas/resumo` conta **pela data de vencimento** ("não representa fluxo de caixa"). Ele soma todos os lançamentos, não só os de fatura, devolve "magnitudes positivas" do líquido e corta em 50 grupos (`gruposTruncados`).
- `UsuarioAtualResponse.id` é o id do **usuário**. Não existe id de conta (tenant) em nenhuma resposta. A `impressao_da_chave` identifica o **token**, não a conta.

---

## Bloqueios

### NG-1. A exclusividade pela impressão do token não impede a mesma unidade em duas clínicas
**Problema.** A R2 diz: "A chave identifica a conta, então dois parceiros com a 'unidade 1' não colidem", com UNIQUE `(impressao_da_chave, unidade_externa_id)`. A chave não identifica a conta. Ela identifica um token de um usuário. Há três casos comuns:
1. O parceiro **gera um token novo** (rotação, ou o antigo vazou) e cola na clínica B. A clínica A continua com o antigo. As impressões são diferentes, e as duas escolhem a unidade 1. **Cada pagamento da unidade 1 conta duas vezes.**
2. Outro usuário da mesma conta do MedX dá o token dele para a clínica B. É o mesmo resultado.
3. A R1 ("a chave só vale no grupo") é contornada da mesma forma. Com um token diferente da mesma conta, uma clínica de **outro grupo** escolhe a unidade 1.

O mesmo vale para o setor e o profissional: UNIQUE `(impressao_da_chave, 'setor', id)`.

**Correção no texto (R1, R2, R3):**
> "**Identidade da conta do MedX:** `impressao_da_conta = HMAC(pepper, 'medx-conta' ‖ id da unidade de menor id ‖ documento normalizado dessa unidade)`, calculada no teste de conexão a partir de `/financas/unidades`. O documento não é gravado (S-6), só entra no HMAC. Toda exclusividade usa a conta, nunca o token: UNIQUE `(provedor, impressao_da_conta, 'unidade', id)`, `(provedor, impressao_da_conta, 'setor', id)`, `(provedor, impressao_da_conta, 'profissional', id)`. A regra do grupo da R1 vale para a `impressao_da_chave` **e** para a `impressao_da_conta`. Se a `impressao_da_conta` de uma clínica muda (chave nova, ou a primeira unidade foi apagada no MedX), a escolha da unidade, do setor e dos profissionais é **apagada** e a integração **pausa** com 'Confira qual clínica do MedX é esta'. Ela nunca continua com a escolha antiga."

Se o `appsec` preferir outra forma de identificar a conta, a exigência é a mesma: **a chave da exclusividade não pode mudar quando o token muda.** A colisão entre duas contas diferentes (mesmo id e mesmo documento na unidade de menor id) recusa a escolha e não duplica. É o lado seguro do erro.

### NG-2. Se o MedX ignorar o `UnidadeId`, cada clínica soma a conta inteira, e nada avisa
**Problema.** O parâmetro não tem semântica documentada. Se ele for ignorado (nome errado, versão da API, filtro sobre a unidade da *fatura* e não do lançamento), a resposta tem o mesmo formato. Cada clínica do grupo grava o faturamento da conta inteira, e a soma do grupo vira N vezes o total. Hoje a lista branca (`Lancamento` em `faturamento-do-medx.ts:64`) **não lê** `unidade`, então o código não teria como perceber.

**Correção no texto (R4):**
> "A lista branca do lançamento passa a ter `unidade.id`. **Todo** lançamento recebido com `UnidadeId = X` precisa ter `unidade.id === X`. Um só lançamento com outra unidade, ou sem unidade, aborta o ciclo da clínica como violação de contrato, e **nada é gravado**. A unidade que vale é a **do lançamento**, não a da fatura. O id da unidade é inteiro com sinal (negativo é válido) e é gravado como `bigint`. 'Sem unidade' é `unidade` nulo ou ausente, e só isso."

Novo aceite na **C.0**, antes de ligar o faturamento por unidade: na conta real, ler a janela de um mês **sem** `UnidadeId`, separar por `unidade.id` em memória e conferir que cada parte é exatamente o que vem com `UnidadeId` daquela unidade (mesmos ids de lançamento, mesmos centavos). Comparar também, por amostra, `unidade` do lançamento com `unidade` da fatura (`/financas/faturas/{id}`). Se divergirem, o spec volta ao gate: a escolha de qual unidade conta é de produto.

### NG-3. Trocar a unidade deixa o faturamento da unidade velha contando como desta clínica
**Problema.** A R4 diz "relê tudo (13 meses)", e as duas coisas não são iguais. Medido no código atual:
1. **O que tem mais de 13 meses nunca é relido** (releitura a partir de 2025-11-01, hoje). A clínica A troca da unidade 1 para a 2, a B passa a escolher a 1, e os dias de A anteriores a esse corte continuam com os pagamentos da unidade 1. **A e B contam os mesmos pagamentos**, para sempre.
2. **Entre a troca e o fim da releitura**, as linhas de A são da unidade 1 e a cobertura é "completa" (`faturamento-lido.ts:74` só conta linhas). A meta medida pelo MedX mostra um percentual sobre o dinheiro da outra clínica.
3. **A trava de leitura vazia trava a troca.** Se a unidade nova não tem pagamento na janela (clínica recém-aberta no MedX), `gravar` vê `pagamentosLidos === 0` e linhas antigas com pagamentos (`faturamento-do-medx.ts:248`). A leitura aborta toda hora, e o número da unidade velha fica na tela.
4. **Corrida.** Uma leitura que começou com a unidade 1, antes da troca, termina depois dela. A guarda A5 compara só `faturamento_ultimo_sucesso_em`, então essa leitura grava. Se ela era a completa, grava também `faturamento_releitura_em`, e com isso **desfaz o pedido de releitura**.

**Correção no texto (R4, nova subseção "Trocar de unidade"):**
> "1. `leituras_de_faturamento_externo` e `historico_de_faturamento_externo` ganham `unidade_externa_id bigint NOT NULL`, e a UNIQUE passa a ser `(clinica_id, provedor, unidade_externa_id, dia)`. As linhas de outra unidade **ficam gravadas** (não há DELETE, e voltar para a unidade antiga não perde nada). **Nenhuma leitura as usa:** `faturamentoLidoDoMedx` filtra pela unidade escolhida **agora**, e a cobertura conta só as linhas dessa unidade. Até a releitura terminar, o período fica 'leitura incompleta', e a meta medida pelo MedX fica `null`, nunca um percentual.
> 2. A trava de leitura vazia compara só com linhas **da mesma unidade**.
> 3. `integracoes_da_clinica.faturamento_unidade_lida`, no mesmo papel de `faturamento_fuso_lido` (N2): unidade escolhida ≠ unidade lida ⇒ a leitura é a completa.
> 4. A leitura guarda a unidade com que **começou**. Dentro da transação, sob o advisory lock, ela confere se a escolhida ainda é a mesma. Se não for, ela é 'superada' e não grava nada, nem `faturamento_releitura_em`.
> 5. A primeira leitura depois da troca cobre **do dia mais antigo que a clínica já tem gravado** (de qualquer unidade) até hoje, ou 13 meses, o que for mais antigo. Dia que a unidade nova não cobre fica sem linha, isto é, 'não lido', e nunca com o número da unidade velha."

### NG-4. A meta já medida pelo MedX muda de valor com a troca, e o spec não diz isso
**Problema.** `metas_*.medida_por = 'medx'` congela a **régua** (N-B6), mas não a **unidade**. O valor medido é recalculado a cada pedido, a partir das linhas (`medidaDoMes` → `medirFaturamentoConferido`). Com a NG-3, outubro medido pela unidade 1 passa a ser medido pela unidade 2, e o percentual de um mês fechado muda. Isso vale para a meta do mês, para os KR e para as séries de `indicadores.service.ts` com `medida_por = 'medx'`.

**Congelar o valor antigo não é opção.** Seria contar o dinheiro da unidade 1 na meta passada de A e, quando B escolher a unidade 1, também na de B. É exatamente a duplicação que o spec proíbe.

**Correção no texto (R4):**
> "Trocar de unidade é **correção de configuração**: a unidade anterior estava errada. As metas, os KR e as séries medidos pelo MedX passam a ser medidos pela unidade nova **em todos os meses**, inclusive os fechados. O percentual de mês fechado pode mudar, e isso fica dito na tela de confirmação da troca ('As metas medidas pelo MedX serão recalculadas com Exemplo Centro. Meses anteriores podem mudar.') e na trilha (de → para, com a data). Os Indicadores mostram, ao lado do selo 'lido do MedX', a unidade e desde quando ela vale. Ninguém lê isso como edição no MedX: a troca não gera linha em `historico_de_faturamento_externo`, porque as linhas da unidade nova são inserções."

### NG-5. A transição (R5) não diz o que fazer com linhas gravadas sem filtro
**Problema.** Toda linha gravada antes deste spec é o faturamento **da conta inteira**. "Nenhuma está ligada. A conferir no deploy" é uma observação, não uma regra. Se houver uma linha que seja (ambiente de homologação, uma clínica ligada entre hoje e o deploy), a escolha automática da R5 ("uma unidade e um setor") a herda como se fosse da unidade.

**Correção no texto (R5):**
> "A migration grava `unidade_externa_id = 0` (o marcador 'conta inteira, antes do filtro'; 0 nunca é unidade no MedX) em toda linha existente de `leituras_de_faturamento_externo` e `historico_de_faturamento_externo`. Essas linhas não são lidas por ninguém. Toda integração com faturamento ligado tem `faturamento_unidade_lida = NULL`, o que força a leitura completa (NG-3.3). A migration registra no log quantas linhas marcou por clínica, só a contagem. O deploy confere que deu zero, e um número diferente de zero vai para o dono antes de ligar qualquer coisa."

### NG-6. O Q2 e a propriedade da G-3 não podem ser medidos pelo `/financas/resumo`
**Problema.** O spec manda medir o "sem unidade" pelo `financas/resumo` agrupado por unidade. Esse endpoint usa outra régua:
- conta **pela data de vencimento**, e o faturamento do FIR é pela data do pagamento (N-B2);
- soma **todos** os lançamentos, e o FIR só conta os de fatura (`faturaId`, A3);
- devolve magnitude do **líquido** (crédito − débito/taxa), e o FIR usa `valorOriginal`;
- corta em 50 grupos;
- soma valores sem arredondar por pagamento. Medido acima: R$ 100,00 no MedX contra R$ 100,01 na soma das clínicas, sem erro nenhum.

A "soma das clínicas = total da conta − sem unidade − não escolhidas" comparada com esse total **sempre** diverge, e alguém vai "consertar" a diferença.

**Correção no texto (Q2 e G-3):**
> "O resumo serve só como ordem de grandeza, e é rotulado assim. A medida que vale é feita uma vez, na C.0: `lancamentos` **sem** `UnidadeId`, com os mesmos filtros da leitura (`Tipo=receber`, `Status=pago`, janela de pagamento, só com `faturaId`, valor de `valorOriginal`, arredondado por pagamento), separados em memória por `unidade.id`, guardando só quantidade e total por grupo, sem lançamento nem paciente. A propriedade da G-3 é conferida **em centavos arredondados por pagamento, dos dois lados**, e nunca contra um total que o MedX somou. Lançamento sem unidade e unidades não escolhidas aparecem na tela do painel como 'fora de todas as clínicas: N lançamentos' (só contagem), para que a gestora saiba que existem."

### NG-7. O agendamento que muda de setor no MedX vira cartão ativo nas duas clínicas
**Problema.** A R3 diz: "Se a confirmação por id devolver um agendamento de fora do filtro, o FIR ignora" e "O mesmo agendamento não pode virar cartão em duas clínicas, porque o setor e o profissional são exclusivos". As duas frases juntas dão dois cartões ativos:
1. **O agendamento muda de setor no MedX** (a paciente foi remarcada para a outra unidade). Em A, ele some da lista do setor 1, é confirmado por id (`agenda-do-medx.ts:221`), volta com o setor 2 e é **ignorado**. O cartão de A fica "marcado" para sempre e nunca recebe cancelamento nem remarcação. B lê o setor 2 e cria o cartão dele. A recepção das duas clínicas liga para confirmar a mesma consulta.
2. **O FIR troca o filtro de A** (setor 1 → 3) e B passa a escolher o setor 1. Os cartões de A ficam (regra 27) e B cria os dela para os mesmos agendamentos.
3. Nos dois casos, os conhecidos fora do filtro são reconfirmados por id **a cada ciclo** até a data passar. Eles consomem o `MAXIMO_DE_CONFIRMACOES_POR_CICLO`, e os sumidos reais caem em "não decididos" (`agenda-do-medx.ts:215`).

**Correção no texto (R3, "Sair do filtro não é sumir"):**
> "a) **Mudou no MedX:** a confirmação por id devolve o agendamento com setor ou profissional fora do filtro desta clínica ⇒ o cartão **sai do fluxo de confirmação** desta clínica com o motivo 'foi para outra clínica do MedX'. Não vai para Recontatar (a paciente não foi perdida) e não é apagado (regra 27). Conta como 'saiu' nos indicadores, nunca como 'desmarcou'.
> b) **Mudou no FIR (o filtro):** os compromissos futuros fora do filtro novo recebem `fora_do_filtro_em`. Eles saem dos 'conhecidos' do ciclo, não são reconfirmados por id e não entram no 'sumiu'. Os cartões ficam como estão e aparecem numa proposta para a recepção ('N consultas saíram do filtro da agenda'), que decide.
> c) A frase 'o mesmo agendamento não pode virar cartão em duas clínicas' passa a ser: 'a agenda nunca **cria** cartão para o mesmo agendamento em duas clínicas; um cartão antigo de outra clínica fica em proposta, nunca ativo em silêncio.'"

A lista branca de `AgendamentoPorId` passa a ter `setor.id` e `profissional.id`. Sem isso, o caso (a) não tem como ser detectado.

---

## Ajustes (não bloqueiam, entram no spec)

- **A-1. Lançamento que muda de unidade no MedX.** Cada clínica relê no seu horário. Por até 1 hora (mês corrente e anterior) ou até 1 dia (o resto dos 13 meses), o pagamento pode aparecer nas duas clínicas ou em nenhuma. Depois de 13 meses ele nunca se move: fica na clínica antiga e não aparece na nova (está atribuído à clínica errada, mas não é contado duas vezes). O spec diz isso. Qualquer soma do grupo (carteira, painel do parceiro) só soma clínicas cujo `faturamento_ultimo_sucesso_em` cobre o mesmo instante, ou rotula 'leituras de horários diferentes'.
- **A-2. Sair do grupo** (R1) desliga a integração. O spec diz também que a escolha da unidade, do setor e dos profissionais é **liberada** na mesma transação, e que as metas MedX dessa clínica ficam `null` ('faturamento do MedX desligado'), nunca 0%.
- **A-3. Modo profissionais.** Uma chamada por profissional: dedupe por id de agendamento entre as chamadas (A10), e a trava de leitura vazia vale por profissional e por janela. Uma chamada que falha aborta o ciclo inteiro.
- **A-4. Escolha automática da R5** só acontece se a `impressao_da_conta` não estiver em nenhuma outra clínica. Se estiver, pausa.
- **A-5. Ids.** Unidade, setor e profissional são inteiros com sinal e são gravados como `bigint`, nunca como texto com zero à esquerda nem como `number` depois do limite. O `UsuarioAtualResponse` já avisa: "pode ser negativo".

---

## Testes que o QA deve escrever

**Domínio (fast-check):**
1. **Partição.** Gerador: lista de lançamentos com `unidade ∈ {u1..uk, sem}`, valor decimal de 0 a 4 casas, perto de `.xx5`, dia qualquer. Para todo subconjunto escolhido `E` de unidades: `Σ_{u∈E} total(u) === total(conta) − total(sem) − Σ_{u∉E} total(u)`, em centavos arredondados **por pagamento**, por dia e no período. Inclui o caso `33.3350 / 66.6650 / 10.00` → 3334 + 6667 = 11001 − 1000.
2. **Exclusividade.** Para toda sequência de escolhas de unidade em N clínicas, nenhuma unidade de uma mesma `impressao_da_conta` fica em duas clínicas. Para todo pagamento, a quantidade de clínicas que o contam é ≤ 1.
3. **Troca e volta.** Unidade 1 → 2 → 1: o total final de cada dia é igual ao de uma leitura única da unidade 1. Nenhuma linha da unidade 2 entra.

**Leitor com transporte falso:**
4. A URL de `/financas/lancamentos` sempre tem `UnidadeId=<escolhida>`.
5. **MedX ignora o filtro** (o falso devolve lançamentos de duas unidades): o ciclo aborta e nada é gravado.
6. Lançamento com `unidade: null`, com `unidade` ausente e com `unidade.id` negativo de outra unidade: os três abortam a leitura filtrada. Na calibração sem filtro, os dois primeiros caem em "sem unidade" e o terceiro na unidade dele.
7. **Troca para unidade sem pagamento:** a leitura grava zeros para a unidade nova e não cai na trava de leitura vazia. A tela mostra zero da unidade nova, não o número da velha.
8. **Corrida:** leitura começa com a unidade 1, a troca para a 2 acontece no meio, e a leitura termina. Resultado 'superada': nada gravado, `faturamento_releitura_em` intacto, e a próxima leitura é a completa.
9. **Mais de 13 meses:** dias gravados há 15 meses pela unidade 1. Depois da troca, nenhum deles conta para a clínica (relidos pela unidade 2 ou 'não lidos').
10. Três leituras sem mudança, depois da troca: nenhuma linha nova, nenhum histórico (regra 26).
11. **Agenda (a):** agendamento do setor 1 confirmado por id com o setor 2 sai do fluxo de A com o motivo 'foi para outra clínica', não vai para Recontatar e não é reconfirmado no ciclo seguinte.
12. **Agenda (b):** troca de filtro com 200 conhecidos fora do filtro. Nenhuma confirmação por id é gasta com eles, e um sumido real do filtro novo é decidido no mesmo ciclo.

**E2e sobre Postgres real:**
13. **Duas clínicas, duas unidades, um lançamento sem unidade.** A + B = conta − sem unidade, centavo a centavo, pela resposta HTTP dos Indicadores de cada clínica (com `valores`), e nenhum id de lançamento nas duas.
14. **Token rotacionado:** clínica A com token T1 e clínica B com token T2 da mesma conta (`impressao_da_conta` igual). B tentar a unidade de A é recusado.
15. **Meta medida pelo MedX** de um mês fechado: o percentual antes e depois da troca é o da unidade correspondente. Entre a troca e a releitura, o percentual é `null`, nunca o da unidade velha. A trilha tem o de → para.
16. **Migration da R5:** linha pré-existente fica com `unidade_externa_id = 0`, não aparece em nenhum Indicador e força a leitura completa.
17. **Clínica sai do grupo:** a unidade fica livre. Outra clínica a escolhe, e a meta MedX da primeira dá `null`, não o mesmo valor da segunda.

**Calibração C.0 (com a chave real, sem paciente):** a partição sem filtro contra as leituras filtradas (NG-2), a unidade do lançamento contra a da fatura (NG-2), a contagem e o total "fora de todas as clínicas" (NG-6) e a resposta à Q3.

---

## Conferência da v2 (2026-11-24)

**Spec conferido:** `medx-o-que-e-desta-clinica.md` v2. Conferido de novo na fonte: `cofre-de-integracoes.ts:154` (o id opaco) e `agenda-do-medx.ts:188` (`uid_externo`).

**Veredito da primeira conferência:** **ainda reprovado, por 3 pontos** (o veredito final, aprovado, está no fim desta seção). NG-2 a NG-6 estão resolvidos. NG-1 e NG-7 estão resolvidos em parte. A v2 criou um bloqueio novo, o NG-8. Os três se corrigem só no texto do spec, sem decisão de produto.

### Bloqueio a bloqueio

| | Resolvido? | O que falta |
|---|---|---|
| NG-1 | **Em parte** | Ver NG-1-v2 abaixo |
| NG-2 | Sim | R6 e C.0 item 2, como pedido |
| NG-3 | Sim, com ressalva | Os itens 1 a 5 entraram na R6. A chave da linha é que está errada: ver NG-8 |
| NG-4 | Sim | R6 ("correção de configuração"), R10 (`null` ao sair do grupo) e o teste e2e |
| NG-5 | Sim | R11.1 e R11.2. A coluna nova `faturamento_unidade_lida` nasce `NULL`, o que força a leitura completa |
| NG-6 | Sim | C.0 item 3, e a propriedade em centavos por pagamento |
| NG-7 | **Em parte** | (a) e (b) entraram. A UNIQUE que substituiu o (c) não funciona e não libera: ver NG-7-v2 |
| A-1 | Sim | R6 |
| A-2 | Sim | R3 e R10 |
| A-3 | Cai | O modo profissionais saiu |
| A-4 | Sim | R11.3 |
| A-5 | Sim | R4 (`bigint` com sinal) |

**Correção na seção "Testes" do spec.** O teste 11 **não** é de profissionais. Ele é o agendamento que muda de setor no MedX e continua valendo. Ele já está na lista do leitor ("agendamento que muda de setor no MedX: sai do fluxo sem Recontatar"); falta só corrigir a frase "sem o 11 de profissionais". Caem só os testes do A-3.

### NG-1-v2. A unidade ainda pode ser escolhida em duas clínicas quando o documento muda no MedX
**Problema.** A exclusividade da unidade é **só** o UNIQUE global de `impressao_da_unidade`, que é calculado de `id ‖ documento` e **copiado na escolha** (R4).

Cenário: a clínica A escolhe a unidade 1 com a impressão X. Depois, o documento da unidade 1 é corrigido no MedX, e a clínica B testa com um token novo. Para B, a unidade 1 tem a impressão Y, que não está tomada. Numa conta de uma unidade só, a interseção das impressões é vazia, e B ganha uma linha nova em `contas_do_medx`. A R1 não percebe que é a mesma conta. **B escolhe a unidade 1, e A e B contam os mesmos pagamentos.**

Numa conta com várias unidades, a interseção acerta a conta. Ainda assim, nada impede a unidade 1 de ser escolhida pela impressão nova: o setor tem exclusividade por `(conta_do_medx_id, setor_id)`, e a unidade não tem.

**Correção no texto (R1 e R4):**
> "1. Exclusividade da unidade também por UNIQUE `(conta_do_medx_id, unidade_externa_id)` nas escolhas ativas, além da impressão.
> 2. A mesma `impressao_da_chave` aponta sempre para a mesma `conta_do_medx_id`. O gatilho da R3 recusa o contrário.
> 3. Todo teste verde junta à linha de `contas_do_medx` as impressões que viu (união), quando a interseção acerta exatamente uma linha.
> 4. A rodada de faturamento confere, antes de ler, se a impressão atual da unidade escolhida (uma página de `/financas/unidades`) é a gravada na escolha. Se mudou, pausa com 'Confira qual clínica do MedX é esta' e não lê.
> O que sobra é um intervalo de até 1 hora em que o pagamento pode contar em duas clínicas (o documento mudou e outro token escolheu a unidade antes da rodada seguinte). Esse intervalo fica escrito ao lado do A-1."

### NG-7-v2. O UNIQUE "um agendamento, uma clínica" nunca colide, e quando colidir prende o cartão
**Problema 1, não colide.** A R5 pede UNIQUE global sobre `HMAC(conta_do_medx_id, uid_externo)`. Só que o `uid_externo` já é o id opaco **por clínica**: `HMAC(chaveDosIds, "${clinicaId}:${provedor}:${tipo}:${id}")`, em `cofre-de-integracoes.ts:154` e `agenda-do-medx.ts:188`, e a R8 ainda soma a geração. O mesmo agendamento tem `uid_externo` diferente em A e em B, então o índice **nunca recusa**. A garantia do texto não existe.

**Problema 2, não libera.** Corrigida a colisão, o índice prende o agendamento na primeira clínica. Dois casos:
- **(a)** O agendamento vai do setor de A para o de B. O cartão de A sai do fluxo, mas a linha continua tomando o índice. B registra "já é de outra clínica" e **nunca cria o cartão**. A consulta real fica sem ninguém para confirmar.
- **(b)** O filtro de A muda e B escolhe o setor antigo. A mesma coisa acontece com todos os compromissos `fora_do_filtro_em`.

**Correção no texto (R5, "Um agendamento, uma clínica"):**
> "A chave do índice é `HMAC(pepper próprio, 'fir:integracoes:agendamento' ‖ conta_do_medx_id ‖ geracao ‖ id do agendamento no MedX)`, calculada do id **cru**, nunca do `uid_externo`. Ela é gravada numa coluna própria, só nas linhas que tomam o agendamento. **Liberação:** em (a), a mesma transação que tira o cartão do fluxo ('foi para outra clínica do MedX') libera a coluna. Em (b), a coluna é liberada quando a recepção decide a proposta (mantém como cartão sem agenda, ou exclui), ou quando o compromisso passa. Até lá, a outra clínica conta 'já é de outra clínica' e tenta de novo no ciclo seguinte."

Teste: (a) de ponta a ponta, com A e B na mesma conta. Depois de no máximo dois ciclos, existe exatamente **um** cartão ativo, e ele é o de B.

### NG-8 (novo). A linha do faturamento é identificada pelo id da unidade, que se repete entre contas
**Problema.** A v2 identifica cada linha por `(clinica_id, provedor, unidade_externa_id, dia)` e decide a releitura por `faturamento_unidade_lida` (só o id). Só que o id da unidade só é único **dentro da conta**, e a R8 deixa a clínica trocar de conta (recolar a chave depois de sair do grupo, geração nova).

Cenário: a clínica A lia a unidade 1 da conta X. Ela passa para a conta Y e escolhe a unidade 1 de Y. Como unidade escolhida = unidade lida, a leitura **não** é a completa, e a cobertura conta como completas as linhas da unidade 1 da conta X.
1. A tela e a meta mostram o faturamento da conta X como se fosse de Y. Os últimos 2 meses se corrigem na hora seguinte, os 13 meses na noite seguinte, e o que é mais antigo **nunca**.
2. Se a unidade 1 de Y não tem pagamento, a trava de leitura vazia ("mesma unidade") aborta toda hora, e o número de X fica na tela.

É o NG-3 de novo, com a conta trocando no lugar da unidade.

**Correção no texto (R6, "Linhas por unidade" e "Trocar de unidade"):**
> "As linhas de `leituras_de_faturamento_externo` e `historico_de_faturamento_externo` são identificadas pelo **`escolha_id`** (R5, LG-7), e não pelo id da unidade: UNIQUE `(clinica_id, provedor, escolha_id, dia)`. `unidade_externa_id` fica só como informação. Toda mudança de unidade, de conta ou de geração cria um `escolha_id` novo. Trocar a chave mantendo a mesma conta e a mesma unidade, depois de NG-1-v2.4 confirmar a impressão, mantém o `escolha_id`. `faturamento_unidade_lida` passa a ser `faturamento_escolha_lida`. A cobertura, a trava de leitura vazia e a guarda de 'superada' comparam o `escolha_id`. Na R11, o marcador da transição passa a ser `escolha_id NULL`, e não `unidade_externa_id = 0`."

Consequência aceita: voltar para a unidade antiga relê tudo, em vez de reaproveitar as linhas antigas. É o comportamento certo, porque essas linhas estão velhas.

Teste: a clínica lê a unidade 1 da conta X, troca para a unidade 1 da conta Y (sem pagamento), e nenhum centavo de X aparece nos Indicadores. A cobertura fica "incompleta" até a leitura completa, e a leitura completa não cai na trava.

### Veredito final (2026-11-24, depois da segunda revisão)

**Aprovado em números.** Conferi de novo só os trechos alterados: R1 (linhas 98–127), R4 (191–216), R5 "Um agendamento, uma clínica" (235–257), R6 (278–304), R11 (422–438) e Testes (460–473).

| | Situação |
|---|---|
| NG-1-v2 | **Resolvido.** A mesma `impressao_da_chave` aponta sempre para a mesma conta, e todo teste verde junta à conta as impressões que viu (R1). A unidade tem UNIQUE `(conta_do_medx_id, unidade_externa_id)`, e a rodada confere a impressão e pausa se ela mudou (R4). A janela de até 1 hora está escrita na R6 |
| NG-7-v2 | **Resolvido.** A posse é calculada do id cru do MedX mais a conta, sem a clínica. Ela é liberada nos três casos: mudou no MedX (na mesma transação), mudou no FIR (quando a recepção decide ou a consulta passa) e a escolha foi apagada. Nunca fica cartão ativo nas duas clínicas |
| NG-8 | **Resolvido.** As linhas são identificadas por `escolha_id`, e `faturamento_escolha_lida` decide a releitura. A trava de leitura vazia e a guarda de "superada" comparam a escolha. Na R11 o marcador é `escolha_id NULL` |
| Teste 11 | **Corrigido** |
| R1 × R4 | **Decidido na R1** (linha 127), como recomendado |

**Uma correção de texto, obrigatória antes do T1 (não reabre o gate):**
- A R4, linha 216, ainda diz "Trocar de chave apaga a escolha e pausa". A R1, linha 127, diz que substitui essa frase, mas a frase continua lá. Quem implementar só a R4 apaga a escolha em toda troca de chave. Não há risco de dinheiro (só força uma releitura completa à toa), mas o spec fica com duas regras para o mesmo caso. A linha 216 precisa ser apagada, ou trocada por "Ver R1: a escolha sobrevive à troca de chave na mesma conta".

**Para o QA, ao escrever o teste do NG-8:** o teste precisa afirmar três coisas, e não só que a leitura completa roda:
1. nenhum centavo da conta X aparece nos Indicadores;
2. a cobertura fica "incompleta" até a leitura completa;
3. a unidade 1 de Y sem pagamento não cai na trava de leitura vazia.

### Ajuste (não bloqueia)
- **R1 × R4, a troca de chave.** A R4 diz "Trocar de chave apaga a escolha e pausa". A R1 tem "Trocar a chave da conta", que troca em todas as clínicas. O texto precisa dizer qual vale para a ação da R1. Recomendação: mantém a escolha se a conta (interseção) e a impressão da unidade escolhida batem no teste da chave nova. Se não batem, apaga e pausa. É a regra de NG-1-v2.4 e de NG-8.
