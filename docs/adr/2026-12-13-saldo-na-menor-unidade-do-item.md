# O saldo do item é guardado na menor unidade dele

**Data:** 2026-12-13 · **Estado:** aceita · **Migration:** 0129

## Contexto

Vídeo da diretoria, 11/12: a tirzepatida está cadastrada como "conta em Frasco, aplica em mg, 1 Frasco = 60 mg", e a saída de **2,5 mg** em paciente foi recusada com "Converter 2,5 mg para Frasco não dá um valor exato". O cadastro estava certo.

A causa é a representação. Todo movimento era gravado em **milésimos da unidade de estoque** (`medida`), então o menor passo desse item é 0,001 frasco = 0,06 mg. 2,5 mg é 1/24 de frasco, e nenhuma casa decimal representa isso exatamente. Num frasco de 60 mg, só 7,5 e 15 mg passavam; 2,5, 5, 10 e 12,5 mg, as doses reais, eram recusadas.

O protótipo aceita, arredondando para 0,042 frasco (`Math.round(q/u.f*1000)/1000`). Arredondar resolve a tela, mas cada dose baixa um pouco mais do que foi aplicado. No fim do frasco, a Análise acusaria uma falta que não existiu (cerca de 0,5 mg por frasco), e a diferença da Análise existe justamente para mostrar perda real (regra 13).

A regra 8 já dizia o certo: *"inteiro na menor unidade indivisível declarada do item"*. A implementação usava a unidade de estoque, que não é a menor.

## Decisão

1. **A unidade do saldo é a de uso quando o item declara uma** (`unidadeDoSaldo = unidUso ?? medida`). Todo valor gravado do item fica em milésimos dela: movimentos e diferenças reconhecidas. O rascunho da contagem e o mínimo do item continuam em `medida`, como foram digitados, e são convertidos ao concluir a contagem e ao comparar. Item sem unidade de uso não muda nada.
2. **Uma porta de escrita, `paraSaldo`, exata.** Compra → estoque → uso é multiplicação pelos fatores do cadastro, e a conversão que não fecha continua sendo erro (regra 10). Com a dose na menor unidade, a dose sempre fecha.
3. **A tela continua falando em `medida`.** Saldo, análise e contagem são mostrados na unidade de estoque (`doSaldoParaMedida`, arredondado meio-para-cima no milésimo, **só para exibir**), com a dose ao lado quando há unidade de uso ("0,958 Frasco · 57,5 mg"). A contagem continua sendo digitada em `medida`.
4. **Custo por medida continua no cadastro.** O custo de uma quantidade divide pelos milésimos do saldo que cabem numa medida (`milesimosPorMedida`), em vez da constante 1000.
5. **A sobra (regra 15) é contada em medidas inteiras da unidade do saldo:** o descarte completa até o próximo múltiplo de `milesimosPorMedida`.
6. **Unidade de estoque, unidade de uso e fator de uso não mudam depois que o item tem movimento.** Mudar qualquer um deles reinterpretaria todo o histórico gravado. Antes desta ADR, o cadastro deixava mudar a `medida` sem aviso. A unidade e o fator de compra continuam livres: eles só valem na entrada.
7. **A migration 0129 converte os itens que já têm unidade de uso.** Ela multiplica os milésimos gravados por `fator_uso / 1000` e recusa a migração se algum valor não fechar exato. Em produção, em 13/12, eram 5 itens, com fatores 60, 100 e 1.

## Consequências

- Saída em mg, U ou UI de qualquer dose com até 3 casas é aceita exatamente, e a Análise não ganha falta artificial.
- Mostrar em `medida` arredonda no milésimo, e só na tela: somas e diferenças são feitas antes, na unidade do saldo.
- Quem cadastrou a unidade de uso errada num item que já tem movimento precisa criar um item novo. É o preço de o histórico não mudar de significado.
- A regra 9 do `CLAUDE.md` ("saldo é sempre em `medida`") passa a dizer: gravado na unidade do saldo, mostrado em `medida`.

## Junto: o uso em paciente com vários itens

No mesmo vídeo, a clínica pediu para lançar, num atendimento só, todos os produtos aplicados na paciente. O protótipo registra um item por vez, e repetir paciente, data e observação para cada produto é retrabalho no balcão. **Divergimos do protótipo:**

- Só o **uso em paciente** aceita várias linhas (item, quantidade, unidade e validade). Paciente, data e observação são informados uma vez. Descarte, uso interno e ajuste continuam um item por vez, porque cada um tem o seu motivo.
- `POST /v1/estoque/movimentos/uso` grava tudo numa transação: se uma linha é recusada, nenhuma é gravada, e o erro diz qual item. Metade do atendimento lançada seria a ficha da paciente registrando só parte do que ela recebeu.
- Cada linha passa pelo mesmo caminho do consumo avulso: conversão, lote FIFO e sobra de frasco (regra 15). Não há uma segunda versão dessas regras.
- O teto é de 20 linhas por registro: é um atendimento, não uma planilha.
