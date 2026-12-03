# O teste de conexão conta as consultas de cada setor

**Data:** 2026-12-03 · **Estado:** aceita · **Substitui, em parte:** gate LGPD A4 da `integracao-medx` ("o teste nunca lê agendamento")

## Contexto

A FIR lê a agenda de um setor só do MedX, o escolhido no passo 5. A sugestão era pelo nome: o setor cujo nome contém o nome da clínica do MedX.

No Dr. Alyson, o nome levou a "FILIAL - SCC", um setor que existe e está vazio; as consultas estavam todas em "Clínica". Ficaram semanas de leituras com zero, sem ninguém perceber. O ADR `2026-12-02-ritmo-do-medx-e-setor-vazio` passou a avisar o setor vazio e a sugerir o outro setor quando a conta tem só dois. Numa conta com três ou mais, a FIR não sabia qual dos outros tinha agenda.

## Decisão

1. **O "Testar conexão" conta as consultas de cada setor nos próximos 14 dias.** Pede `/agenda/agendamentos/detalhes` com `SetorId`, como a leitura da agenda, e só **conta** os itens.
   - O leitor aceita cada item como `unknown` e não lê campo nenhum. Paciente, horário e status nunca são interpretados, guardados nem logados.
   - Teto de 200 por setor (2 páginas). 200 aparece como "200 ou mais".
   - No máximo 20 setores contados; acima disso, a contagem fica de fora.
   - Qualquer falha (inclusive o limite do MedX) para a contagem e não derruba o teste. O setor fica "não contado".
2. **O número fica em `catalogo_do_teste.consultas_proximas`**, com o mesmo prazo do instantâneo (24 h), e chega ao painel no contrato `CatalogoDoMedxNoPainel`.
3. **A sugestão (`sugerirSetor`, em `packages/domain`) usa a contagem:**
   - setor contado com zero nunca é sugerido pelo nome;
   - sem candidato pelo nome, sugere o setor com consultas, se for um só;
   - dois ou mais candidatos continuam sem sugestão.
   - A sugestão nunca grava sozinha: quem configura confere e grava.
4. **A lista do passo 5 mostra a contagem** ("Clínica (200 ou mais consultas nos próximos 14 dias)") e o texto da sugestão diz o motivo (pelo nome, ou por ser o único com consultas).
5. **Quem decide se o setor é desta clínica é a clínica, e a tela diz o que a escolha traz** (`avisoDoSetorDaConta`, na tela). Quando a conta tem mais de uma clínica do MedX e o setor escolhido não tem o nome da clínica escolhida, o passo 5 avisa:
   - quais são as clínicas da conta;
   - que todas as consultas marcadas naquele setor aparecem aqui;
   - que, para trazer só as desta clínica, a recepção dela marca as consultas num setor só dela no MedX.

   A FIR não bloqueia nem decide. A troca continua exigindo a confirmação do titular (R7), que fica na trilha. Caso real: na conta do Dr. Alyson, a sede e a filial recebem pagamentos todo mês, e todas as consultas estão no setor "Clínica". Ler a agenda inteira e separar só na FIR continua descartado (spec `medx-o-que-e-desta-clinica`, "Alternativas descartadas").

## Consequências

- **O termo de autorização do titular precisa cobrir a contagem.** Texto proposto para a próxima versão do termo: *"Para sugerir o setor correto da agenda, a FIR pode contar quantas consultas cada setor da conta tem nos próximos 14 dias. Somente a quantidade é registrada; nenhum dado de paciente dos setores não escolhidos é armazenado."*
- O teste faz mais chamadas: até 2 por setor. Com o ritmo de 1 s por chamada, uma conta com 5 setores leva uns 10 s a mais.
- A contagem é de quando o teste rodou; vale enquanto o instantâneo vale (24 h).
- O dado de agendamento de setores não escolhidos passa pela memória do worker durante a contagem, e é descartado na hora. É o único ponto em que a FIR toca o que está fora do setor escolhido.
