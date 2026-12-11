# Categorias de despesa da clínica

**Data:** 2026-12-11 · **Estado:** aceita · **Migration:** 0128

## Contexto

Pedido da diretoria (mensagem de 11/12): em Financeiro › Contas a pagar, "as categorias de pagamento estão travadas. Poderia incluir uma opção de 'incluir categoria'?". O dono e o sócio definiram quem inclui: a categoria é "cadastrada no admin", porque "não faz sentido qualquer um conseguir incluir categoria a rodo".

Até aqui, as categorias eram as dez do protótipo e do MANUAL cap. 14 (`CATEGORIAS_DESP`). O contrato recusava qualquer outra. O protótipo não permite incluir, então isto é uma divergência de produto, e por isso vira ADR. A coluna `contas_a_pagar.categoria` já é `text` desde a 0009, exatamente para isto ("acrescentar uma categoria para uma clínica não pode exigir migration"). E a Visão do mês já põe um nome desconhecido em `Outras despesas`, então nada sumia do total.

O precedente são as categorias de entrada (0087): são por clínica, e só `contas.gerir` inclui e (des)ativa.

## Decisão

1. **As dez continuam fixas e iguais em toda clínica.** A clínica **inclui** outras, que se somam às dez (tabela `categorias_de_despesa`, por clínica, com RLS).
2. **Quem inclui e (des)ativa é `contas.gerir`.** Pelos perfis padrão, são a administradora e o Financeiro. A recepção não tem essa chave, e quem só tem `contas` lê a lista mas não inclui. É a mesma chave que cadastra conta e que gere as categorias de entrada. O "admin" da conversa é o da clínica, e não o nosso painel interno: pelo painel, cada categoria nova viraria um pedido para a Firmare.
3. **Toda categoria incluída declara o tipo, fixa ou variável.** É ele que põe a despesa no grupo certo da Visão do mês. Sem o tipo, a soma `fixas + variáveis` continuaria certa, mas a categoria cairia em `Outras despesas`.
4. **Nome e tipo não mudam depois; só o estado.** A conta guarda o NOME da categoria. Renomear mudaria o histórico das contas, e trocar o tipo mudaria o resultado de meses já fechados. Um gatilho na 0128 garante isso no banco. **Desativar** é estado, nunca exclusão (regra 20): a desativada não aparece numa conta nova, mas a conta que já a tem continua com ela, editável, e continua contando na Visão do mês.
5. **Nome igual a uma das dez, ou a outra da clínica, é recusado** (409). A comparação ignora caixa e acento (`normalizar_nome`). Caso contrário, haveria duas linhas "Marketing".
6. **A ordem da lista é uma regra só** (`categoriasEmOrdem`, em `packages/domain`):
   - as fixas da tabela, depois as fixas da clínica;
   - as variáveis da tabela, depois as variáveis da clínica;
   - `Outras despesas` sempre por último, que é o que a mantém como a rede da Visão do mês.

   A tela, a rota e a Visão do mês usam essa mesma função.
7. **A conta valida no servidor:** a categoria precisa ser uma das dez ou uma da clínica ativa. A exceção é a categoria que a conta já tem.

## Consequências

- Rotas novas: `GET /v1/categorias-de-despesa` (`contas`), `POST` e `PATCH /:id` (`contas.gerir`, só `{ ativa }`).
- `SalvarConta.categoria` passa de `enum` a nome com 2 a 40 caracteres, e a existência é cobrada no serviço. No filtro do relatório 10, as dez continuam como lista fechada e a categoria da clínica vai pelo `categoriaId`, que o servidor resolve dentro da clínica (a da vizinha é 422). Filtro de relatório nunca é texto livre: ele é gravado em favorito (LGPD L-IN-7).
- Na tela, o formulário de conta ganha "+ Incluir categoria" (nome e tipo), com a lista das já incluídas e o botão de desativar ou reativar. O formulário só abre para quem tem `contas.gerir`.
- Um nome que não é das dez nem da clínica (dado antigo, migrado) continua caindo em `Outras despesas` na Visão do mês, como antes.
