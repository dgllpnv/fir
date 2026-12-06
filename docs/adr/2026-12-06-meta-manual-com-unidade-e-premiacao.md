# Meta manual com unidade, e a observação / premiação da meta

**Data:** 2026-12-06 · **Estado:** aceita · **Migration:** `0126_meta_manual_com_unidade_e_premiacao.sql`

## Contexto

Pedido da cliente (Equipe › Metas): *"quando coloco uma meta por pessoa só consigo colocar em quantidade, não consigo colocar valor nem percentual. Seria bom ter um campo de observações pra colocar a premiação por meta atingida."*

A 0019 fixou (decisão 4) que **o alvo é um inteiro e a escala vem do indicador**. Para os oito automáticos isso continua certo. A "Outra meta" (`manual`) tinha escala fixa `qtd`, e isso não cobre "vender R$ 5.000 em cremes" nem "NPS de 90%".

## Decisão

1. **A meta manual ganha unidade escolhida** — `unidade_manual` ∈ `qtd | valor | pct`, obrigatória na manual e proibida nas automáticas (`CHECK unidade_manual_so_na_manual`). **Emenda a decisão 4 da 0019 só para a manual**: nela, a escala vem da unidade da linha. As escalas são as mesmas três (unidade, centavos, ponto percentual 0–100), então `alvo` e `realizado_lancado` continuam um `bigint` só, e `atingimentoDaMeta` serve as três sem conversão. As manuais anteriores foram preenchidas com `qtd`.
2. **A regra mora em um lugar:** `tipoDaMeta(indicador, unidadeManual)` em `packages/domain/metas-de-pessoa.ts`. Contrato, serviço, tela e trilha perguntam a ela.
3. **A manual em R$ é tratada exatamente como `orc_valor`:** viaja em `metaEmDinheiro`/`realizadoEmDinheiro` (redigidos sem `valores`, regra 17), e criar, editar, trocar a unidade ou lançar o resultado dela exige `valores` (403) — com o alvo ou o resultado escolhidos, o percentual que atravessa a redação entregaria o outro (achado F3).
4. **A unidade só muda antes do lançamento** (409 com resultado lançado): o número lançado está na escala antiga, e "15 avaliações" relido em reais é R$ 0,15.
5. **Observação / premiação** — `observacao_da_meta`, texto até 280, opcional, em toda meta. Copiar metas do mês anterior leva unidade e observação, nunca o resultado.

## A observação é redigida, e por quê

Premiação é remuneração — a mesma razão de `salario` não atravessar. Sem `valores`:

- a resposta traz `observacaoDaMeta: null` (o nome está em `CAMPOS_MONETARIOS`; a redação continua no ponto único, nenhum `if` no endpoint);
- escrever nela é 403; omitir o campo na edição **não mexe** nela, para que quem não a vê possa corrigir o alvo de uma meta de quantidade sem apagar o prêmio.

**Nome próprio, não `observacao`:** a redação casa nome de chave em qualquer resposta, e `observacao` apagaria a observação de paciente, despesa e contagem. A coluna também se chama `observacao_da_meta`, porque a trilha (`GET /v1/auditoria`) entrega nome de coluna normalizado para camelCase — e assim ela sai redigida na trilha sem remendo. O alvo e o resultado da manual em R$ na trilha são renomeados por `unidade-na-trilha.ts` (como já era com `orc_valor`); uma linha parcial de `UPDATE` de uma meta que **algum dia** foi em reais é tratada como dinheiro (na dúvida, apaga).

**Minhas metas:** a própria pessoa segue a regra que já valia para o valor da própria meta — vê a observação/premiação só se tiver `valores`. Isso pode ser revisto como decisão de produto (a premiação existe para motivar quem a recebe), mas exigiria uma exceção nomeada na redação, não um `if`.

## Divergência do protótipo

No protótipo (`IND_PES`) a meta manual é sempre `qtd` e não há observação. Divergimos a pedido da cliente; as clínicas migradas não têm dado afetado (toda manual vira `qtd`, que é o que ela era).
