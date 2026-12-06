# "Orçamento enviado" pela Nova tarefa vai para a Jornada

**Data:** 2026-12-06 · **Estado:** aceita · **Complementa:** ADR `2026-11-19-orcamento-direto`

## Contexto

A ficha da paciente tem duas portas para registrar um orçamento:

- **Aba Orçamentos → "Novo orçamento"** (`POST /v1/tarefas/orcamentos`). O cartão nasce na etapa `orcamento`, com valor e evento `registrarOrcamento` no histórico. Aparece na Jornada ("Orçamentos em aberto"), na aba Orçamentos e nos "orçamentos para retomar" de Hoje.
- **"Nova tarefa" com o tipo "Orçamento enviado"** (`POST /v1/tarefas`). A rota genérica só põe etapa em tipo de agenda. A tarefa nascia sem etapa, sem valor e sem histórico. A Jornada filtra `etapa IS NOT NULL`, e ela não aparecia em lugar nenhum dos três.

Em produção, uma clínica criou 1 orçamento pela Nova tarefa. Não o viu na Jornada, apagou 44 segundos depois e refez pelo "Novo orçamento".

## Decisão

1. **Na Nova tarefa, escolher "Orçamento enviado" troca o formulário pelo do "Novo orçamento"** (`FormularioDeNovoOrcamento`, o mesmo do cartão e da ficha): valor, procedimentos ou programa, retomada, contato e nota. Prazo, horário, responsável, campanha, repetir, retroativo e urgente somem: a rota do orçamento não os recebe. O cartão é de quem registra, no hoje do servidor.
2. **O envio vai para `POST /v1/tarefas/orcamentos`**, pela mesma função da aba Orçamentos (`components/orcamento-direto.ts`). Depois de salvar, a tela abre a ficha no cartão novo (`/pacientes/:id?tarefa=:id`), como o "Novo orçamento".
3. **Sem paciente escolhida, o formulário não aparece.** A tela pede a paciente primeiro.
4. **`POST /v1/tarefas` recusa "Orçamento enviado" com 422** (`nasceNaJornada`, em `packages/contracts`). O servidor sempre valida: a tela é conveniência. É 422 e não 400 porque o corpo é válido; a rota é que é a errada, e a mensagem aponta a certa.

## Consequências

- **Divergência do protótipo.** No protótipo, "Orçamento enviado" pela Nova tarefa era uma tarefa solta, fora da jornada. Aqui ele sempre entra na Jornada, com valor. É o comportamento que a clínica esperava.
- Quem não tem `jornada` vê o formulário, mas recebe o 403 da rota do orçamento, como no "Novo orçamento". A página `/nova` não passa essa permissão para a tela.
- Nada legítimo usava a rota genérica com esse tipo. A migração da v20 e o orçamento direto gravam por SQL no serviço, não por HTTP. Dois testes de financeiro (`recebimentos`, `visao-do-mes`) criavam o orçamento pela rota genérica e passaram a usar a rota do orçamento. O de `visao-do-mes` já era recusado no parse e passava sem orçamento nenhum.
- `PATCH /v1/tarefas/:id` ainda aceita trocar o tipo para "Orçamento enviado" sem mexer na etapa. Fica em aberto.
- O "Concluir e criar nova" que escolher "Orçamento enviado" não liga a cadeia do fluxo (`tarefaOrigemId`): a rota do orçamento não o recebe.
- Testes: `apps/api/src/tarefas/orcamento-pela-nova-tarefa.e2e.test.ts` (422 em agendada, retroativa e série, nada gravado; o direto cai na coluna `orcamentos`) e `apps/web/src/components/orcamento-direto.test.ts`.
