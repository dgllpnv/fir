# Unidades do MedX com documentos diferentes não impedem ligar

**Status:** aceita · 2026-11-24 · substitui o item 3 da ADR [2026-11-17 chave do MedX como a clínica tem](2026-11-17-chave-do-medx-como-a-clinica-tem.md) na parte "documentos diferentes recusam"

## Contexto

Em 23/11 uma clínica em produção testou a chave de um médico. O MedX aceitou a chave, com todas as permissões necessárias, e o usuário alcança 33 unidades com documentos diferentes. O teste recusou: "o usuário do MedX alcança unidades de mais de uma empresa".

A trava partia da ideia de que documentos diferentes podiam ser **outra clínica**, e que o faturamento somaria o dinheiro dela. A documentação oficial do MedX (OpenAPI v1, lida em 24/11) desmente a premissa:

- **A chave pertence a uma conta só:** "A conta e o autor das alterações são identificados pelo token." Toda unidade que a chave alcança é da conta da própria clínica. Documentos diferentes ali são médicos ou empresas do grupo cadastrados como unidade de negócio.
- **A agenda não tem filtro por unidade:** `/agenda/agendamentos/detalhes` filtra por profissional, paciente, setor e status. A trava nunca protegeu a agenda, só impedia a clínica de ligar.
- **Trocar de usuário não resolve:** qualquer usuário da mesma conta enxerga as mesmas unidades.

## Decisão

1. Documentos diferentes não recusam mais. A contagem de documentos vai para o log, sem os documentos.
2. Nenhuma unidade continua recusando.
3. A regra "uma credencial, uma clínica" (S-6, `conta_externa_id` único) continua.

## Consequências

- O faturamento lido é o da conta inteira do MedX. Uma conta do MedX que atenda **duas clínicas clientes separadas da FIR** somaria as duas. Nesse caso, liga-se só a agenda até existir a escolha de unidades: `/financas/lancamentos` aceita `UnidadeId`, e é por aí que se separa, quando um caso real pedir.
