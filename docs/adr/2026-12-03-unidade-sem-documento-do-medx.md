# A unidade sem documento do MedX leva o usuário na impressão

**Data:** 2026-12-03 · **Estado:** aceita · **Altera:** spec `medx-o-que-e-desta-clinica` R1 ("Unidade sem documento: o `id` entra junto com a marca 'sem documento'")

## Contexto

A FIR reconhece a conta do MedX pelas impressões das unidades: `HMAC(provedor | id | dígitos do documento)`. Sem documento, entrava só `id | -`.

Toda conta do MedX nasce com a unidade "Geral", de id 1 e sem documento. Por isso, a "Geral" de duas contas diferentes dava a mesma impressão.

Em 03/12/2026, a Clínica Rage colou a chave dela. A conta dela tem só a "Geral". O teste caiu na conta do Dr. Tadeu, que também tem a "Geral", e a recusa foi "Esta conta do MedX já está ligada com outra chave". Apagar e colar a chave de novo dava sempre o mesmo resultado. Eram contas diferentes: usuários do MedX diferentes, e unidades diferentes.

## Decisão

1. **Sem documento, a impressão leva o usuário do MedX dono da chave:** `provedor | id | - | u:<usuário>`.
   - Uma conta tem uma chave só no FIR (SG-1, "uma conta, uma chave"), logo um usuário só. Dentro da conta, a impressão não muda.
   - Entre contas, a "Geral" deixa de cruzar.
   - Com documento, nada muda: o usuário não entra.
2. **A escolha gravada com a impressão antiga continua valendo.** A impressão antiga (`id | -`) é calculada ao lado da nova, só para reconhecer a escolha já gravada (o Dr. Tadeu escolheu a "Geral"). O teste de conexão e a rodada do faturamento a aceitam. Ela nunca vai ao resolver da conta e nunca é gravada de novo.
   - Assim a escolha do Dr. Tadeu não muda de `escolha_id`: nenhum cartão vai para revisão e o faturamento não relê.
3. **A rodada do faturamento usa o usuário gravado pelo último teste verde** (`usuario_externo_id`). Sem ele, pergunta ao MedX.

## Consequências

- **Trocar a chave por a de outro usuário do MedX** muda a impressão da unidade sem documento. Se a clínica escolheu essa unidade, a escolha sai e a tela pede para conferir (R4). É o lado seguro: nunca junta duas contas.
- **As contas em uso não perdem a conta no deploy.** Uma clínica cujo último teste foi recusado não tem a chave como prova; se todas as unidades dela fossem sem documento, as impressões novas não achariam a conta antiga. Medido em 03/12 nas contas reais: Dr. Alyson tem 2 unidades, todas com documento; Núcleo GA tem 10 de 33 com documento; Dr. Tadeu tem 2 de 3. Em todas, as unidades com documento seguram a conta.
- **Uma conta só com unidades sem documento** é reconhecida pela chave depois do primeiro teste verde (NG-1-v2). Antes dele, cada chave nova cria uma conta nova. Também é o lado seguro.
- As impressões antigas da "Geral" que já estão em `impressoes_da_conta_do_medx` ficam até a retenção (90 dias sem integração). Ninguém mais as calcula, então não juntam nada.
- Teste: `teste-de-conexao-da-conta.e2e.test.ts` ("a 'Geral' de duas contas diferentes") falha com a impressão antiga e passa com a nova.
