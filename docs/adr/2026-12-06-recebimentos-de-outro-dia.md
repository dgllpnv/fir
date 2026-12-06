# Recebimentos: a lista escolhe o dia

**Data:** 2026-12-06 · **Estado:** aceita · **Diverge de:** protótipo (seção "Recebimentos de hoje", sem filtro)

## Contexto

Em Recebimentos, a lista mostrava só os recebimentos de hoje. Para ver os de ontem, a equipe abria o Relatório 8 ("recebimentos"). A produção mostra isso acontecendo várias vezes. A cliente pediu: "coloca um filtro de data".

O protótipo só tem "Recebimentos de hoje". A rota `GET /v1/recebimentos` já aceitava `dia` e `de`/`ate`, sem teto de janela e sem recusar o futuro.

## Decisão

1. **A lista escolhe UM dia, não um período.** No cabeçalho: dia anterior, campo de data, próximo dia e "Hoje". Começa em hoje e nunca passa de hoje. O título vira "Recebimentos de 05/12" fora de hoje.
   - Período continua no Relatório 8, que exige `finmes`. A lista é tela de trabalho, não relatório.
2. **`hoje` vem do servidor**, e as setas fazem aritmética de calendário sobre o dia civil (`somarDiasNaTela`). Nenhum `new Date()` do navegador decide o dia (regra 24).
3. **O servidor recusa com 422** (`problemaNaConsultaDeRecebimentos`, em `packages/contracts/src/financeiro.ts`): `dia` ou `ate` depois do hoje da clínica, `ate` antes de `de`, e janela `de`/`ate` acima de 31 dias (o mesmo teto de `ultimosDias`).
4. **Registrar não troca o dia da lista.** Se o lançamento é de outro dia, o aviso diz em qual lista ele está.
5. **O estorno não mudou.** O recebimento avulso de um dia passado se estorna da lista desse dia, pela mesma regra de antes.

## Consequências

- **Regra 6 (conferência às cegas):** a lista por item já existia para hoje, com o caixa aberto. Levar a mesma lista para outro dia não expõe nenhum total. **Nenhum total por forma foi acrescentado**, nem para dia passado: o agregado por forma de um dia com caixa aberto é o esperado com outra etiqueta.
- **Redação de valores (regra 17)** vale igual: sem `valores`, o dia passado vem com `valor: null`. Testado em `recebimentos-de-outro-dia.e2e.test.ts`.
- O dia é o dia civil da clínica: um recebimento às 23:30 de lá é daquele dia, mesmo que em UTC já seja o seguinte. Também testado.
- Quem chamava a rota com janela maior que 31 dias passa a receber 422. Nenhum chamador da web ou dos testes fazia isso.
