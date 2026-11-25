# Uma conta do MedX para as clínicas de um grupo, uma unidade e um setor por clínica

**Status:** aceita · 2026-11-24 · os três pareceres (appsec, LGPD, números) aprovaram o spec na conferência da v2. Substitui o item 3 da ADR [2026-11-24 unidades com documentos diferentes](2026-11-24-unidades-do-medx-com-documentos-diferentes.md): a regra S-6 de uma credencial por clínica. Também substitui a consequência "liga-se só a agenda" da mesma ADR.

Spec: [`medx-o-que-e-desta-clinica.md`](../specs/medx-o-que-e-desta-clinica.md).

## Contexto

- **Quem contrata pode ter várias clínicas.** No FIR, cada uma é uma clínica e elas ficam juntas num `Grupo`. No MedX, elas são unidades de uma conta só.
- **A S-6 recusa a mesma chave na segunda clínica.** Sem a S-6, nada separaria as clínicas: a agenda e o faturamento viriam da conta inteira, e cada clínica somaria tudo.
- **O dono decidiu (24/11):** a chave é do titular e vale nas clínicas do grupo dele. Em cada clínica se escolhe **uma** clínica do MedX. O financeiro não duplica.
- **O MedX não devolve um id da conta.** O `usuario-atual` devolve o id do **usuário**: dois tokens da mesma conta têm ids diferentes, e o `conta_externa_id` da S-6 nunca identificou a conta.

## Decisão

1. **A conta do MedX é identificada pelas unidades que ela alcança.**
   - Cada unidade tem uma impressão: HMAC de `id` e documento.
   - Duas chaves são da mesma conta quando as impressões se cruzam.
   - A identidade fica em `contas_do_medx` e `impressoes_da_conta_do_medx`, com PRIMARY KEY global na impressão.
2. **A conta só é usada por clínicas de um mesmo grupo.**
   - O grupo precisa ser ativo, sem ser o Firmare nem o de arquivo.
   - A regra é do banco: gatilhos `SECURITY DEFINER` com advisory lock.
   - Sair do grupo apaga a chave da clínica na mesma transação.
3. **O grupo restringe, mas não autoriza** (ADR 0017). Quem autoriza é o titular da conta, no termo de cada clínica. A autorização vale para uma conta.
4. **Uma unidade do MedX por clínica do FIR, e um setor da agenda por clínica.**
   - A exclusividade é do banco.
   - O faturamento lê com `UnidadeId`, e a agenda com `SetorId`.
   - Todo item que volta é conferido. Um só fora do filtro aborta a rodada sem gravar.
5. **Uma conta tem uma chave.** "Trocar a chave da conta" troca em todas as clínicas, e só depois de um teste verde na mesma conta.
6. **O modo "pelos profissionais" fica fora.** Um profissional que atende em dois setores traria a agenda da outra clínica.
7. **As linhas do faturamento são identificadas pela escolha** (`escolha_id`). O id da unidade não serve, porque se repete entre contas. Trocar de unidade relê tudo e recalcula as metas medidas pelo MedX, inclusive as de meses fechados.
8. **Exceção à regra 19:** `contas_do_medx` e `impressoes_da_conta_do_medx` são **entre clínicas**, sem `clinica_id`. A `posse_de_agendamento_externo` não é exceção: tem `clinica_id` e RLS, e só o índice UNIQUE cruza clínicas.
   - Elas existem justamente para impedir que duas clínicas peguem a mesma coisa.
   - Têm RLS `FORCE` sem policy e nenhum GRANT a papel da aplicação.
   - O acesso é só por funções `SECURITY DEFINER`, que nunca devolvem dado de outra clínica fora do grupo.

## Alternativas descartadas

- **Uma chave por clínica, com usuário do MedX por clínica:** o MedX não separa a visão por usuário, e todo usuário da conta vê a conta inteira. A Marília também pediu para não criar usuários (ADR 2026-11-17).
- **Várias unidades por clínica do FIR:** foi a v1 do protótipo. O dono escolheu uma unidade por clínica.
- **Filtrar a agenda só no FIR, lendo tudo:** leria a agenda de outras clínicas (LGPD art. 6º, III). O filtro vai na origem e é conferido.
- **Identificar a conta pelo id do usuário:** é a premissa errada da S-6.

## Consequências

- **Na conta com várias unidades, a agenda não liga mais sem escolher a unidade e o setor.** Hoje ela liga lendo a agenda inteira.
- **Linhas que sobrevivem à troca:** as de faturamento de antes do filtro e as de uma escolha anterior ficam, sem ninguém ler, e um job as apaga em 90 dias.
- **Janelas aceitas, até 1 hora,** em que um pagamento pode contar em duas clínicas:
  - quando o pagamento muda de unidade no MedX;
  - quando o documento da unidade é corrigido no MedX.
- **A calibração C.0, com as chaves reais, confere** que `UnidadeId` e `SetorId` filtram de fato, antes de ligar.
