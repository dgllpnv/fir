# Ações da equipe no indicador

**Data:** 2026-12-06 · **Estado:** aceita · **Migration:** `0127_acoes_da_equipe_no_indicador.sql`

## Contexto

Pedido da cliente (aba Indicadores): *"Consigo criar apenas uma meta por KPI. Pensando em gestão faz sentido um KPI ter uma meta única. Mas as ações do time deveríamos criar tudo ali junto. Exemplo: o OKR é aumento de faturamento sem aumentar agenda; um indicador vai ser o aumento do Ticket médio, que vai ter uma meta. Mas pra alcançar esse indicador teremos 3-4 ações diferentes pra pessoas diferentes do time."* E cada ação precisa de um alvo — em quantidade, R$ ou % — e de uma nota para a premiação.

## Decisão

1. **O KPI continua com uma meta só.** `uma_meta_viva_por_kpi_e_contexto` fica como está — a própria cliente diz que uma meta por indicador faz sentido.
2. **A ação da equipe é uma meta de pessoa do mês ligada ao KPI** (`metas_de_pessoa.kpi_id`, nulo, FK composta `(clinica_id, kpi_id) → kpis`). A meta de pessoa já tem dona, alvo, unidade (`unidade_manual`, 0126), realizado, percentual e observação/premiação, e a redação dela já mora no ponto único (regra 17).
3. **Escrita pelas rotas de metas de sempre** (`/v1/metas-de-pessoa/:mes`), com `kpiId` no corpo: `undefined` não mexe, `null` desliga. Ligar exige o KPI existir na clínica e estar vivo (422) e quem liga poder vê-lo — `indicadores` mais a `permissaoDoValor` dele (403).
4. **Leitura** em `GET /v1/indicadores/kpis/:id/acoes-da-equipe?mes=` (mês padrão: o corrente da clínica, no servidor). Cada ação sai da mesma `montarMeta` da aba Metas, então a redação é idêntica: sem `valores`, nada de dinheiro nem de premiação, e o percentual atravessa. KPI que a pessoa não vê, de outra clínica ou arquivado é 404, como `kpiVisivel`.
5. **Sem `pessoas.gerir`, só as próprias ações.** Ler a meta de outra pessoa exige `pessoas.gerir` hoje (aba Metas), e quem não a tem lê só *Minhas metas*. A rota do KPI segue a mesma régua (`somenteAsMinhas`), em vez de abrir uma segunda porta para a meta e a premiação da colega.
6. **Arquivar o KPI não apaga o vínculo** (é histórico da pessoa); a leitura só mostra KPI vivo, e copiar o mês leva o vínculo só se o KPI ainda estiver vivo.
7. **O "Plano de ação" não muda**: continua tarefa com `kpi_id`, sem alvo.

## Alternativas recusadas

- **Várias metas por KPI.** Quebraria ritmo, projeção e situação do cartão (qual meta?), e a cliente mesma disse que uma meta por KPI faz sentido.
- **Alvo na tarefa do plano de ação.** Duplicaria a meta de pessoa — alvo, unidade, realizado, percentual, premiação, redação e a média de atingimento — numa segunda entidade, e as duas divergiriam no primeiro ajuste.

## Consequências

- A ação conta na média de atingimento da pessoa (é uma meta dela) e no limite de 12 metas por pessoa no mês.
- A aba Metas mostra "Ligada ao indicador {nome}" no cartão da meta ligada; o nome vem `null` quando quem lê não vê o KPI.
- A ação criada no KPI é uma "Outra meta" (`manual`); uma meta automática ligada pela API também aparece, com o realizado calculado.
- `apagarClinicaDeTeste` apaga `metas_de_pessoa` antes de `kpis` (a FK nova).
