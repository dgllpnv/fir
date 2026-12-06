# "Pacientes sem atendimento" ganha o modo "último atendimento entre duas datas"

**Data:** 2026-12-06 · **Estado:** aceita · **Altera:** relatório 2 (`pacientes-sem-atendimento`) da spec `indicadores-e-insights`

## Contexto

O relatório 2 só perguntava "sem atendimento há X meses" ou "há X dias": tudo que é mais antigo que o corte entra, sem limite do outro lado. A cliente pediu: "consigo colocar 'sem atendimento há X tempo' mas não um limite. Melhor seria 'pacientes com último atendimento entre data inicial e data final'". É o relatório mais rodado numa das clínicas (9 execuções em poucos dias, algumas com filtro de tipo).

O protótipo não tem o módulo de Relatórios, então não há comportamento a seguir: é decisão de produto, registrada aqui.

## Decisão

1. **Um terceiro modo, exclusivo:** `ultimoAtendimentoDe` + `ultimoAtendimentoAte` (dias civis `AAAA-MM-DD`, os dois juntos). O filtro aceita exatamente um dos três modos (meses, dias, intervalo); misturar é 422.
2. **Intervalo inclusivo nos dois dias**, no fuso da clínica. O último atendimento já é um dia civil (o `MOVIMENTO` da lista, ou o dia da conclusão no fuso, com tipo), então "entre de e até" é a janela semiaberta `[de, até + 1)` da regra 23, comparada dia a dia.
3. **Janela máxima de 24 meses**, a mesma de todo período dos relatórios (`JANELA_MAXIMA_EM_MESES`, appsec C13) e a mesma régua do modo em meses. Não usamos os 730 dias do modo em dias: dois limites quase iguais com unidades diferentes confundem, e o de meses já é o dos outros períodos.
4. **`até` depois de hoje é 422 no servidor.** O schema não sabe o dia de hoje; quem sabe é o servidor (regra 24). Na tela, o campo Até tem `max` = o hoje vindo do servidor.
5. **Com `tipo`**, a régua é o último atendimento concluído daquele tipo, como nos outros modos. Colunas, ordem e resumo não mudam. O texto do filtro no cabeçalho é "Último atendimento entre 01/06/2026 e 31/08/2026".
6. **Na tela**, um seletor "Buscar por": "Sem atendimento há…" (o de antes, padrão) ou "Último atendimento entre…", que mostra De e Até.

## Compatibilidade

- Os favoritos gravados com `semAtendimentoHaMeses` ou `semAtendimentoHaDias` continuam passando no mesmo schema (`.strict()`, campos novos opcionais), voltam à tela no modo "há" e rodam como antes. Há teste e2e disso.
- O favorito novo, com intervalo, guarda datas fixas: rodá-lo daqui a um ano dá o mesmo recorte de dias, não um recorte que anda com o calendário. É o que a cliente pediu ("entre data inicial e data final").
- A campanha criada a partir do relatório usa o mesmo schema, então também aceita o modo novo.
