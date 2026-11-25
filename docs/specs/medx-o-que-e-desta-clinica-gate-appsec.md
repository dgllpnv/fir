# Gate appsec — `medx-o-que-e-desta-clinica.md` (spec, antes do código)

**Data:** 2026-11-24. **Revisor:** especialista-seguranca-appsec.
**Conferido na fonte:** `docs/specs/integracao-medx.md` e `integracao-medx-gate-appsec.md` (S-1, S-3, S-4, S-6, S-8, S-11, S-12, S-14); `apps/api/migrations/0092_integracoes_da_clinica.sql`; `0025` (`grupos`), `0042` (`grupos.origem`), `0067` (`grupos.padrao`), `0068` (`participacao_clinica_grupo`, policy só para `fir_carteira`, `REVOKE ALL ... FROM fir_app, fir_painel`); `apps/api/src/integracoes/{integracoes-no-painel.service.ts, teste-de-conexao.ts, medx/leitor-do-medx.ts}`; `apps/api/src/banco/banco.service.ts` (`semIsolamentoDeClinica` = pool de `fir_app`); ADRs 0011, 2026-11-10-clinica-em-varios-grupos, 2026-11-24-unidades-do-medx; OpenAPI do MedX (`/agenda/setores`, `/financas/unidades`, `/financas/profissionais`, `/agenda/agendamentos/detalhes`, `/financas/lancamentos`, `UsuarioAtualResponse`).

**Veredito:** **reprovado como está, com 8 bloqueios.** A direção (uma unidade do MedX por clínica do FIR, leitura filtrada no MedX) está certa e reduz a superfície em relação a hoje. O que reprova é uma premissa falsa sobre o que a chave identifica e o fato de a invariante do grupo estar descrita como checagem de serviço, sem dizer quem a mantém quando o grupo muda. Tudo se resolve no texto do spec, sem mudar a decisão do dono.

Severidades: **B** = bloqueia o spec · **A** = ajuste obrigatório antes do ticket · **N** = nota.

---

## Modelo de ameaça desta mudança

A S-6 era uma defesa contra **erro do Operador**: colar na clínica B o token da A. Com isso, a B ganha cartões e pacientes da A, ou seja, dado de saúde de outro controlador numa clínica que não tem base legal para ele, e o sistema fica calado. O spec troca "nunca em duas clínicas" por "só dentro do grupo, e cada clínica com a sua unidade". Essa troca só vale se três coisas forem verdade:

1. a exclusividade da unidade, do setor e do profissional é feita pela **conta** do MedX, e não por um identificador que muda quando muda o token;
2. "grupo" quer dizer "mesmo dono da conta", e continua querendo enquanto a integração estiver ligada;
3. o filtro pedido ao MedX é conferido no que volta.

O spec, do jeito que está, não garante nenhuma das três.

Uma chave vazada do parceiro já lê a conta inteira no MedX. O FIR não amplia isso (G-1 está correto). O risco novo é **interno**: o FIR passa a gravar dado de pacientes de uma unidade na clínica errada.

---

## Bloqueios

### SG-1 (B) — A chave não identifica a conta. A exclusividade por `impressao_da_chave` se contorna com um segundo token.

O R2 diz: "A chave identifica a conta, então dois parceiros com a 'unidade 1' não colidem." Isso não é verdade. O Token pessoal é **do usuário**. `UsuarioAtualResponse` devolve `id` do usuário e nenhum id de conta, e `conta_externa_id` em `teste-de-conexao.ts` é `u.id`, isto é, o **usuário**. A ADR 2026-11-24 diz que qualquer usuário da mesma conta enxerga as mesmas unidades. Daí:

- **Dois tokens, uma conta.** A clínica A usa o token do médico e escolhe a unidade 5. A clínica B usa o token da recepcionista da mesma conta e também escolhe a unidade 5. `(impressao_A, 5)` e `(impressao_B, 5)` não colidem: o faturamento duplica (regra 3) e a agenda do setor é lida duas vezes.
- **A regra do grupo cai junto.** O segundo token tem outra impressão e outro `conta_externa_id`, então pode ser colado numa clínica de **outro grupo**, e a checagem do R1 nem vê a conta. Era isso que a S-6(2) queria impedir com o `conta_externa_id`, e ela também se apoiava no id do usuário.
- **Rotação.** O parceiro revoga o token e gera outro. A clínica A recebe o novo, a B continua com o antigo, e a mesma unidade cabe nas duas.

**Correção no texto (R1, R2, R3, T1, T3):**
1. No teste de conexão, o worker calcula, para **cada unidade alcançada**, `impressao_da_unidade = HMAC(pepper próprio, rótulo "fir:integracoes:unidade", provedor || unidade.id || documento normalizado)`. O documento entra só dentro do HMAC e nunca é gravado. Grava o conjunto na integração (`unidades_alcancadas text[]`). Essa coluna fica fora do GRANT de `fir_app`, entra na denylist de `auditoria_sem_segredos` e fica fora da trilha do painel.
2. **"Mesma conta" passa a ser interseção não vazia de `unidades_alcancadas`**, e não a mesma impressão de chave. A regra do grupo (R1) se aplica à **conta**.
3. **Uma conta do MedX, uma chave no FIR.** Um token cuja conta se sobrepõe à de outra integração com **outra** impressão de chave é recusado, com a mensagem "Esta conta do MedX já está ligada com outra chave. Use a mesma chave, ou troque a chave em todas as clínicas da conta". A troca de chave da conta é uma ação só. Enquanto uma clínica estiver com a chave antiga, ela fica pausada. Isso também simplifica a S-4: há uma chave a revogar no MedX.
4. Com (3) em vigor, `(impressao_da_chave, 'setor', id)` e `(impressao_da_chave, 'profissional', id)` voltam a ser exclusividade válida. **A exclusividade da unidade escolhida é UNIQUE global por `(provedor, impressao_da_unidade_escolhida)`**, independente da chave: ela é a garantia do dinheiro e não pode depender de (3) estar certo.
5. Renomear `conta_externa_id` para `usuario_externo_id` no spec (a coluna pode ficar). O nome atual induziu a premissa errada.

Casos de abuso: dois tokens da mesma conta em duas clínicas do mesmo grupo, com a mesma unidade, dão recusa. Um token de outro usuário da conta do parceiro numa clínica de outro grupo dá recusa. Uma rotação feita em uma clínica só não abre a unidade para a outra.

### SG-2 (B) — "Grupo de parceiro" não está definido, e o `Grupo` da carteira não é uma fronteira de dono.

`grupos` é "vínculo comercial estável entre a Firmare e um conjunto de clínicas" (0025). Uma clínica pode estar em vários grupos (ADR 2026-11-10), e um grupo pode nascer de conversão de lead (`origem = 'conversao_de_lead'`, 0042). Nada no banco diz que todas as clínicas de um grupo são do mesmo dono da conta MedX. Uma rede de consultoria com donos diferentes é um grupo válido. Além disso, "parceiro" já é termo do glossário com outro sentido (`Parceiro do cliente`, CONTEXT.md), o que fere a regra de vocabulário.

O R1 também não é simétrico. Ele olha "o grupo de parceiro em que a clínica está" (a que está gravando). Não diz o que acontece quando a clínica que **já tem** a chave está em dois grupos, nem quando ela não tem grupo nenhum.

**Correção no texto (R1):**
1. Cunhar o termo no `CONTEXT.md` antes (por exemplo, "grupo que conta para a chave do MedX"). Definição: um `Grupo` com `ativo AND NOT padrao AND NOT arquivo`, com a participação ativa (`ate IS NULL`).
2. A regra, escrita como predicado sobre o **conjunto** C de clínicas da mesma conta (SG-1), já contando com a clínica nova. A conta é admissível se `|C| = 1`, ou se existe exatamente um grupo G que conta tal que **toda** clínica de C participa de G e **nenhuma** clínica de C participa de outro grupo que conta. Clínica sem grupo ou em dois grupos não divide a conta com ninguém, nos dois sentidos.
3. **Confirmação explícita do Operador** na segunda clínica em diante: "Esta chave é da conta de Clínica X. Esta clínica é do mesmo dono?". O texto vai para a trilha do painel. O grupo é a condição necessária; a confirmação é o registro de quem afirmou que o dono é o mesmo.
4. (Recomendado, e vira decisão do produto se for aceito) uma marca no grupo, `mesmo_titular boolean` mudada só pelo Operador com motivo, e a regra só considera grupos marcados. Sem a marca, a rede de consultoria é um caminho para a clínica errada.

### SG-3 (B) — A invariante do grupo tem de viver no banco, sob uma trava só, e ser reavaliada em toda mudança de grupo e em toda leitura.

O R1 diz "checagem no servidor, numa transação com trava" e "se o grupo muda, a integração se desliga". Faltam três coisas:

- **Que trava.** `integracao_chave_unica` era um UNIQUE, que o Postgres serializa sozinho. "Única por grupo" não se escreve como UNIQUE. Duas gravações concorrentes em clínicas diferentes cada uma lê "nenhum conflito" e as duas passam. Um `FOR UPDATE` na própria linha (que é o que `linha(c, true)` faz hoje) não trava a linha da outra clínica.
- **Quem desliga.** Quem muda participação é `fir_carteira`, por `adicionar_clinica_ao_grupo` e `encerrar_participacao_da_clinica`, em outro serviço e outro papel. O backfill e o break-glass também mudam. Um "desliga no serviço" esquece um desses caminhos. E **entrar** num segundo grupo também quebra a invariante pela regra estrita, caso que o spec não cobre. Desativar um grupo (`grupos.ativo = false`) também.
- **Desligar não basta.** "Pede a chave de novo" precisa de `segredo_cifrado = NULL` (S-4). A clínica que saiu do grupo do dono não pode continuar guardando o token dele.

**Correção no texto (R1, T1, T2):**
1. Toda escrita que muda a conta, a chave ou a escolha (`impressao_da_chave`, `unidades_alcancadas`, `usuario_externo_id`, unidade, setor, profissionais) passa por um gatilho `BEFORE INSERT OR UPDATE` em `integracoes_da_clinica` (e nas tabelas de escolha), `SECURITY DEFINER`, `search_path = pg_catalog, public, pg_temp`. O gatilho toma `pg_advisory_xact_lock` sobre cada impressão da conta, **em ordem crescente** para não dar deadlock, e aplica o predicado do SG-2. Vale para o painel, para o worker (que grava o resultado do teste) e para SQL manual.
2. Um gatilho `AFTER INSERT OR UPDATE` em `participacao_clinica_grupo`, e outro `AFTER UPDATE OF ativo` em `grupos`, toma as mesmas travas e reavalia todas as contas das clínicas afetadas. Em toda integração que deixar de ser admissível: segredo `NULL`, `verificacao = 'sem_chave'`, as ligações desligadas, `ultimo_erro` do catálogo ("A clínica saiu do grupo da chave do MedX") e a trilha. Tudo na **mesma transação** da mudança de grupo.
3. **Fail closed na leitura.** No início de cada rodada (agenda e faturamento), o worker chama a função do SG-4 dentro de `comoIntegracoes(clinicaId)`. Se não for admissível, a rodada aborta sem tocar em nada. Isso cobre qualquer caminho que (1) e (2) esqueçam.
4. Testes: duas gravações concorrentes reais (duas conexões, `Promise.all`, barreira); uma remoção de participação concorrente com o PUT da chave; entrar no segundo grupo desliga; desativar o grupo desliga; depois de sair do grupo, `segredo_cifrado IS NULL`.

### SG-4 (B) — A checagem entre clínicas não pode ser `semIsolamentoDeClinica`, nem uma policy afrouxada.

`semIsolamentoDeClinica` usa o pool de `fir_app`, sujeito a RLS. Sem `app.clinica_id`, `integracoes_da_clinica` e `participacao_clinica_grupo` voltam **vazias**, e o `fir_app` nem tem privilégio em `participacao_clinica_grupo` (0068). Uma checagem "existe outra clínica com esta impressão?" feita assim responde "não" e aceita: é **fail-open**. A tentação seguinte, abrir a policy de `integracoes_da_clinica` para "o mesmo grupo", entrega ao painel e ao worker a linha inteira da outra clínica (estado, termo, usuário do MedX).

**Correção no texto (R1, T1):**
1. Uma função `SECURITY DEFINER` (por exemplo, `conta_do_medx_admissivel()`), sem parâmetro de clínica: a clínica vem de `app_clinica_id()` e as impressões vêm da linha da própria clínica. O retorno é `{ admissivel boolean, motivo enum, clinicas_do_mesmo_grupo text[] }`. **`motivo` é um só valor para "outro grupo", "clínica em dois grupos", "a outra clínica não tem grupo" e "outra chave na mesma conta fora do grupo"**: a resposta não distingue esses casos, para não virar oráculo da estrutura de grupos. Os nomes só saem quando `admissivel` é verdadeiro e só de clínicas de C.
2. Uma segunda função, `unidades_tomadas_na_conta()`, para a lista "bloqueada". Devolve `{ impressao_da_unidade, clinica_nome }` só para clínicas do mesmo grupo. Unidade tomada fora do grupo (estado que o SG-3 deveria impedir, mas que pode existir durante uma transição) aparece como "indisponível", sem nome.
3. `REVOKE ALL ... FROM PUBLIC`. `EXECUTE` só para `fir_painel` (as duas) e `fir_integracoes` (só a primeira, para o SG-3.3). Uma guarda pós-migration, como a da 0068, falha se `fir_app` tiver `EXECUTE`.
4. O erro `23505` de qualquer UNIQUE entre clínicas é traduzido **pelo nome da constraint** e nunca logado com `detail`: o `detail` do Postgres traz os valores da chave da outra linha (a impressão).

### SG-5 (B) — "As listas completas ficam só em memória, para a tela" contradiz a S-1.

O teste roda no **worker** (S-1), e a API não tem saída para a internet. A lista de unidades, setores e profissionais nasce no worker e precisa chegar à tela do painel, que fala com a API. "Só em memória" não descreve nenhum caminho que exista. Os caminhos que alguém vai improvisar são todos ruins: dar saída à API (quebra a S-1), devolver a lista no `returnvalue` do job (Redis, `removeOnFail` guarda 20) ou gravar a resposta crua do MedX. E a resposta crua tem `documento`, `cnes`, `logradouro` e `cep` da unidade (o documento pode ser CPF de médico), `smsTelefone` do setor e `nomeCompleto` do profissional.

**Correção no texto (seção "O que o teste de conexão passa a ler", T3):**
1. O worker grava um **instantâneo do catálogo**, numa tabela com `clinica_id NOT NULL`, `ENABLE` e `FORCE ROW LEVEL SECURITY`, policy por `app_clinica_id()`, `SELECT` para `fir_painel` e `fir_integracoes`, **nada** para `fir_app`. A tabela fica fora da trilha da clínica: o gatilho de auditoria não entra, ou entra com a denylist cobrindo as colunas. É substituído inteiro a cada teste e apagado quando a chave sai ou muda.
2. **Lista branca por campo** (parse Zod estrito, teto de tamanho, `nomeSeguro`, S-15). Unidade: `id`, `nome`, `municipio`, `uf`, e `razaoSocial` só se a LGPD aprovar (em unidade de médico ela é o nome da pessoa). **Nunca** `documento`, `cnes`, endereço ou `cep`. Setor: `id`, `nome`; nunca `smsDdd`/`smsTelefone`. Profissional: `id`, `nome`, `ativo`; nunca `nomeCompleto`.
3. O nome do profissional e do setor aparece para o Operador, nunca no bloco da clínica (S-9).
4. Tetos: número de páginas por catálogo e número de itens (por exemplo, 500). Acima do teto, recusa com mensagem do catálogo. Cursor repetido aborta (S-11).

### SG-6 (B) — Identificador vindo do cliente: unidade, setor e profissional só valem se saírem do instantâneo da chave atual.

As rotas do T4 recebem do painel `unidade_externa_id`, `setor_id` e `profissional_id[]`. O spec não diz contra o que esses ids são conferidos. Sem isso, o Operador (ou um corpo de requisição forjado) grava um id que a chave nunca listou. Pode ser uma unidade que a chave não alcança, cujo `UnidadeId` o MedX talvez ignore ou recuse de um jeito que o FIR leia como "sem lançamento". Ou pode ser um id escolhido contra um instantâneo de uma chave **anterior**.

**Correção no texto (R2, R3, T4):** o servidor aceita o id só se ele estiver no instantâneo (SG-5) do **último teste verde da chave atual**, conferido pela impressão da chave gravada junto com o instantâneo. Fora disso, 422 com mensagem fixa. A impressão da unidade escolhida (SG-1.4) é **copiada do instantâneo**, nunca recalculada a partir de dado do cliente. Trocar de chave apaga a escolha e pausa a leitura.

### SG-7 (B) — O filtro pedido ao MedX não é conferido no que volta, e a falta de filtro não é proibida no banco.

A segurança inteira do spec está em "o FIR pede só `SetorId`/`ProfissionalId`/`UnidadeId`". Se o MedX ignorar o parâmetro (nome errado, mudança de versão, permissão do usuário que não restringe), a resposta vem **com a conta inteira**. O FIR cria cartões de pacientes de outra unidade e soma faturamento de todas. Nada no spec percebe. O `AgendaDetalheResponse` traz `setor` e `profissional`, e o `LancamentoResumoResponse` traz `unidade`: dá para conferir, e o spec só pede isso na confirmação por id.

Além disso, o R5 descreve "pausa até alguém escolher" como comportamento, e não como invariante. Uma integração com `agenda_ligada = true` e sem filtro, deixada pela migration, por um caminho esquecido ou por uma troca de chave, leria sem filtro, que é o comportamento de hoje.

**Correção no texto (R3, R4, R5, T1, T5, T6):**
1. **Cada item** da agenda tem `setor.id = setor escolhido` (no modo setor) ou `profissional.id ∈ marcados` (no modo profissionais). **Cada lançamento** tem `unidade.id = unidade escolhida`. Um item fora disso **aborta a rodada inteira** como "contrato inválido" (S-11), com alerta no log só de contagem. Ignorar só esse item não basta, porque um item fora do filtro prova que o filtro não foi aplicado.
2. Só `SetorId` (inteiro). **Nunca** o parâmetro `Setor` (texto, casaria "Centro" com "Centro 2"). `IncluirContato` não é enviado, ou vai `false`, como hoje.
3. CHECK no banco: `agenda_ligada` exige o modo e (o setor ou ao menos um profissional). `faturamento_ligado` exige a unidade escolhida. A migration do R5 desliga o que não satisfizer, **antes** de criar o CHECK, e registra na trilha. O leitor também recusa ler sem filtro (defesa em profundidade).
4. A escolha automática do R5 (uma unidade, um setor) passa pelos mesmos gatilhos do SG-3 e pela trilha. "Escolhido sozinho" é uma escrita como as outras.
5. Testes com transporte falso: um MedX que ignora `SetorId` e devolve dois setores não cria nenhum cartão; um que ignora `UnidadeId` não substitui nenhum dia; um lançamento com `unidade: null` sob filtro aborta.

### SG-8 (B) — "O mesmo agendamento não pode virar cartão em duas clínicas" não é garantido pelo que o spec descreve.

A exclusividade do setor e do profissional é **do momento**, não do histórico. A clínica A tinha o setor X e criou cartões dos agendamentos futuros. O setor passa para a B. A B lê os mesmos agendamentos e cria cartões de novo, porque a idempotência é por `(clinica_id, provider, uid_externo)`. A A mantém os dela, porque "sair do filtro não é sumir". Resultado: dois contatos ao mesmo paciente e dado de saúde dele em duas clínicas. O mesmo acontece no modo profissionais, quando um médico é desmarcado na A e marcado na B.

**Correção no texto (R3, "Idempotência"):** escolher uma das duas e escrever qual.
- (a) **Unicidade por conta:** o `uid_externo` do MedX só vira cartão numa clínica da conta. Isso se faz com um UNIQUE global sobre `HMAC(conta, uid_externo)`, que não exige ler a linha da outra clínica, no mesmo padrão da 0092. O agendamento já ligado na A é ignorado na B e contado no resumo como "já é de outra clínica".
- (b) **Troca de filtro com corte:** a clínica que recebe um setor ou profissional que já foi de outra só cria cartão para agendamento com `criadoEm` posterior à escolha. Os cartões que ficaram na A passam a "fora do filtro" e deixam de ser atualizados.

Recomendação: (a). Ela também protege contra o erro do Operador que o SG-1 não pega.

---

## Recomendações não bloqueantes

- **R-1 (A) — Limite por conta, não só por clínica.** Com N clínicas na mesma conta, a S-12 (1 teste a cada 30 s, cooldown da leitura) vale N vezes contra o **mesmo usuário do MedX**. O 429 ou o bloqueio cai na conta do parceiro inteira. Some um limite por impressão de chave (testes e rodadas), e escalone as rodadas das clínicas da mesma conta no worker.
- **R-2 (A) — Trilha da escolha.** Unidade, setor e profissionais de → para vão à trilha da clínica e à do painel, com o **nome** e o id externo (não é segredo). A impressão da unidade e `unidades_alcancadas` entram na denylist. Teste: depois de escolher e trocar, nenhum `de`/`para` contém uma impressão.
- **R-3 (A) — RLS da tabela de profissionais marcados e da tabela do instantâneo.** As duas com `clinica_id NOT NULL`, `ENABLE`/`FORCE`, policy por `app_clinica_id()`, `REVOKE DELETE` onde a regra 20 pedir, e teste de RLS contra Postgres real (o contexto da B não vê a escolha da A). Os UNIQUE entre clínicas são índices (constraint não passa pela RLS, como na 0092), e nenhuma policy é afrouxada para fazê-los funcionar.
- **R-4 (A) — Troca de unidade e janela de duplicação.** Entre a A liberar a unidade 5 e terminar a releitura completa (13 meses), o histórico da A ainda tem a unidade 5, e a B pode lê-la. Para o `validador-numeros`: a releitura completa da A **apaga antes** de a unidade ficar livre, ou a unidade só fica livre depois da releitura da A. Escrever qual das duas.
- **R-5 (N) — Oráculo de existência.** A rota é `@SoOperador`, e o Operador já enxerga todas as clínicas. A mensagem "ligada a clínicas de outro grupo" não vaza nada que ele não tenha. Mesmo assim: um texto só para todas as recusas (SG-4.1), o mesmo status HTTP, e o limite de requisições do painel valendo para o PUT da chave.
- **R-6 (N) — Sessão do MedX.** O cache em memória é chaveado por `(clinicaId, impressão)` (`leitor-do-medx.ts`). Com a mesma chave em N clínicas, são N JWTs do mesmo usuário. Isso está certo (nenhuma clínica usa o JWT de outra), mas a troca de chave da conta (SG-1.3) precisa chamar `esquecer` em **todas** as clínicas da conta.
- **R-7 (N) — Sugestão de setor.** Ela casa nome e não tem efeito sozinha. Basta garantir que o nome do setor passe por `nomeSeguro` antes de ir para a tela (S-15).
- **R-8 (N) — Escopos.** O spec cita `financas:read`; o código confere `lancamentos:read`/`faturas:read`. As rotas de catálogo novas exigem `financas:read` (unidades, profissionais) e `agenda:read` (setores), segundo o OpenAPI. Alinhar a tabela de escopos do spec com o `avaliarEscopos`.

---

## Casos de abuso para o `engenheiro-qa-automacao`

1. Dois tokens de usuários diferentes da **mesma conta** em duas clínicas do mesmo grupo, com a mesma unidade: a segunda escolha é recusada (SG-1).
2. O token de outro usuário da conta do parceiro numa clínica de **outro grupo**: recusado, sem nome nem contagem de clínicas (SG-1, SG-4).
3. A clínica na rede de consultoria (grupo com outro dono) tenta a chave do parceiro: recusada se a clínica estiver também noutro grupo; e, com a marca do SG-2.4, recusada se o grupo não for de mesmo titular.
4. Duas gravações concorrentes reais, em clínicas de grupos diferentes, com a mesma chave: exatamente uma passa (SG-3).
5. Encerrar a participação da clínica no grupo, por `fir_carteira`: na mesma transação, a integração dela fica `sem_chave` com `segredo_cifrado IS NULL`. Entrar num segundo grupo que conta tem o mesmo efeito. Desativar o grupo também (SG-3).
6. Um `UPDATE` manual que deixa a conta fora do grupo, contornando o serviço: a rodada seguinte do worker aborta sem ler (SG-3.3).
7. `fir_app` sem `EXECUTE` nas funções de checagem; `semIsolamentoDeClinica` não aparece no módulo `integracoes` (teste de arquitetura) (SG-4).
8. O instantâneo do catálogo não contém `documento`, `cnes`, `cep`, `smsTelefone` nem `nomeCompleto`. O job e o Redis não contêm a lista. A sessão da clínica não lê o instantâneo (SG-5).
9. PUT da unidade com um id que não está no instantâneo, ou que está no instantâneo da chave anterior: 422 (SG-6).
10. Um MedX falso que ignora `SetorId`, `ProfissionalId` ou `UnidadeId`: nenhum cartão, nenhum dia substituído, a rodada fica como "contrato inválido" (SG-7).
11. `agenda_ligada = true` sem filtro é recusado pelo CHECK do banco (SG-7.3).
12. O setor X sai da A e vai para a B: nenhum agendamento vira cartão nas duas (SG-8).
13. Nenhuma trilha (`auditoria`, `auditoria_do_painel`), log, `ultimo_erro` ou `failedReason` contém impressão de chave, impressão de unidade ou documento de unidade, depois de colar, testar, escolher, trocar e sair do grupo.

---

## Conferência da v2 (2026-11-24)

Conferi a v2 de `docs/specs/medx-o-que-e-desta-clinica.md` contra cada bloqueio acima.

**Veredito novo: aprovado com ajustes.** SG-3 a SG-8 estão resolvidos. SG-1 e SG-2 estão resolvidos em parte. A v2 criou três bloqueios novos (SG-9 a SG-11) e tem um erro de texto. Todos são parágrafos a acrescentar ao spec. **O T1, o T2 e o T3 não abrem antes disso.** Não é preciso um gate novo: basta conferir os parágrafos.

### Bloqueio a bloqueio

| | Resolvido? | O que falta |
|---|---|---|
| **SG-1** | Em parte | A impressão por unidade, `contas_do_medx`, "uma conta, uma chave", o UNIQUE global da unidade escolhida e o nome `usuario_externo_id` estão no spec. Faltam dois pontos: a **resolução da conta** sob concorrência (SG-9) e a **propagação** de "Trocar a chave da conta" (SG-10). |
| **SG-2** | Em parte | A definição, a regra simétrica sobre C e o termo como confirmação estão no spec. Faltam dois pontos. (1) **Erro de texto** no vocabulário: `origem <> 'arquivo'` não existe. `grupos.origem` é `'operador' \| 'conversao_de_lead'` (0042), e o arquivo é a coluna booleana `grupos.arquivo` (0068). Escrever `ativo AND NOT padrao AND NOT arquivo`. Hoje o `ativo` salva por acaso, porque o grupo de arquivo é inativo por gatilho, mas o texto vira SQL. (2) O termo precisa estar ligado à conta (SG-11). |
| **SG-3** | Sim | Uma nota: com mais de uma conta afetada pela mudança de grupo, as travas são tomadas **em ordem crescente de `contas_do_medx.id`**, e a escrita feita pelo gatilho grava a trilha **da clínica afetada**, não a do ator. Conferir no T1. |
| **SG-4** | Sim | — |
| **SG-5** | Sim | O instantâneo guarda a `impressao_da_unidade` de cada item (o R4 a copia de lá). Ela entra na denylist junto com a `impressao_da_chave`. |
| **SG-6** | Sim | — |
| **SG-7** | Sim | — |
| **SG-8** | Sim | Uma nota de produto, que não é bloqueio: com `fora_do_filtro_em`, a clínica A continua dona do `uid_externo` na UNIQUE da conta. A clínica B, que recebeu o setor, ignora esses agendamentos para sempre ("já é de outra clínica"). Decidir se `fora_do_filtro_em` libera a posse. Do ponto de vista de segurança, as duas opções são aceitáveis, desde que nenhuma dê cartão nas duas ao mesmo tempo. |

### Bloqueios novos, causados pela v2

**SG-9 (B) — `contas_do_medx` é uma tabela entre clínicas, e a resolução da conta tem uma corrida que desfaz a regra do grupo.**
- **Corrida.** O R3 trava `contas_do_medx.id`, mas essa linha ainda não existe quando a conta é vista pela primeira vez. Dois testes concorrentes, em clínicas de grupos diferentes, com tokens da mesma conta nova, não acham nenhuma linha e criam **duas** contas. Cada clínica fica com `|C| = 1`, as duas são admissíveis, e a regra do grupo não se aplica. O alerta "Conta do MedX ambígua" só apareceria num teste posterior.
- **Tabela sem `clinica_id`.** A tabela não tem `clinica_id` e o spec não diz quem a lê. Isso esbarra na regra 19 e no veto "tabela de negócio sem RLS".

Correção no texto (R1, T1):
1. As impressões vão para uma tabela filha, `impressoes_da_conta_do_medx (impressao_da_unidade PRIMARY KEY, conta_do_medx_id)`. A PK global impede que a mesma unidade exista em duas contas. A resolução da conta toma `pg_advisory_xact_lock` sobre cada impressão do teste, em ordem crescente, **antes** de procurar ou criar a linha.
2. `contas_do_medx` e a tabela filha têm `ENABLE` e `FORCE ROW LEVEL SECURITY` **sem policy** para os papéis da aplicação. Não há GRANT a `fir_app`, `fir_painel` nem `fir_integracoes`. O acesso é só por funções `SECURITY DEFINER` (`resolver_conta_do_medx(impressoes text[])`, chamada pelo worker dentro de `comoIntegracoes`, mais as duas da R3), com uma guarda pós-migration. As impressões entram na denylist da trilha.
3. Uma ADR registra a exceção à regra 19: a tabela descreve a conta externa e não pertence a uma clínica; nenhum dado de paciente ou valor entra nela.
4. Teste: dois testes concorrentes (barreira, duas conexões) com tokens da mesma conta em clínicas de grupos diferentes resultam em **uma** conta e **uma** recusa.

**SG-10 (B) — "Trocar a chave da conta" pode empurrar uma chave não verificada para as outras clínicas.**
O R1 diz que a ação troca a chave em todas as clínicas da conta, numa transação. A API só tem o texto da chave no momento em que ela é colada. Se a API selar para todas as clínicas nesse momento, a chave nova chega às clínicas B e C **antes** de qualquer teste provar que ela é da mesma conta. Um token de outra conta, colado por engano, leva as três clínicas para essa conta. Além disso, uma transação só não cabe em `comoPainel`, que fixa uma clínica por transação.

Correção no texto (R1, T2, T3):
1. A API sela a chave nova **só na clínica em que ela foi colada**.
2. Depois de um **teste verde** em que as impressões caiam na mesma `contas_do_medx`, o worker abre a chave e a **sela de novo para cada clínica de C, com o AAD de cada uma** (S-3), cada clínica no seu próprio `comoIntegracoes(clinicaId)`. Cada escrita passa pelos gatilhos da R3 e gera trilha naquela clínica, e o worker chama `esquecer` em cada uma.
3. Se o teste não cair na mesma conta, nada se propaga, e a clínica em que a chave foi colada fica recusada.
4. Até a propagação terminar, B e C ficam pausadas. Isso pede um GRANT novo: `UPDATE` das colunas do segredo para `fir_integracoes`. Escrever no spec que o worker passa a escrever o segredo, e só por esse caminho.

**SG-11 (B) — O termo autoriza "esta clínica", mas não diz qual conta.**
Na v2, o termo da segunda clínica é a confirmação de que ela é do mesmo titular (R7). Só que o termo é registrado antes da chave (passo 1 do fluxo) e grava só o nome do titular. Uma chave de **outra conta**, colada depois na mesma clínica, liga com o termo que foi assinado para a conta anterior.

Correção no texto (R7): a autorização do titular grava `conta_do_medx_id` e `geracao`, que são preenchidos no primeiro teste verde depois do termo. Ligar exige que a autorização tenha os mesmos `conta_do_medx_id` e `geracao` da integração (estender a CHECK da 0092). A clínica mudar de conta ou de geração (R8) invalida a autorização. Teste: com termo assinado para a conta 1, uma chave da conta 2 na mesma clínica não liga.

### Conferência final (v2 com SG-9 a SG-11)

Conferi na fonte: R1 (linhas 98–129), R3, R4, R5 (posse), R7 e R8.

**Veredito: aprovado com 5 ajustes de texto.** Os tickets abrem quando os 5 estiverem no spec, e não é preciso outra conferência do gate. Os testes de cada ajuste entram no T1 ou no T2.

| | Estado |
|---|---|
| SG-1 | Resolvido. Falta só o ajuste 2. |
| SG-2 | Resolvido: o texto diz `NOT arquivo`. |
| SG-3 | Resolvido: as travas vão em ordem, e a trilha é a da clínica afetada. |
| SG-4 a SG-7 | Resolvidos. |
| SG-8 | Resolvido: a posse é liberada nos três eventos, e nunca há cartão ativo nas duas clínicas. Falta só o ajuste 1. |
| SG-9 | Resolvido. Falta só o ajuste 3. |
| SG-10 | Resolvido. Faltam os ajustes 2 e 3. |
| SG-11 | Resolvido. Falta só o ajuste 4, que a troca da `geracao` pelo `conta_do_medx_id` na R8 tornou necessário. |

**Os 5 ajustes:**

1. **`posse_de_agendamento_externo` precisa de RLS (veto da regra 19).** A R5 dá a UNIQUE global e não diz mais nada. Escrever o seguinte:
   - `clinica_id NOT NULL`, `ENABLE`/`FORCE ROW LEVEL SECURITY` e policy por `app_clinica_id()`;
   - o índice UNIQUE sobre o HMAC é a única coisa que cruza clínicas, como na 0092: a constraint não passa pela RLS;
   - a posse é tomada com `INSERT ... ON CONFLICT DO NOTHING`, sem ler a linha da outra clínica;
   - cada liberação apaga só a linha da própria clínica, no contexto dela;
   - o HMAC entra na denylist da trilha.
2. **Onde fica a chave vigente da conta durante a troca.** A R1 diz que todas as integrações da conta usam a mesma `impressao_da_chave`, e que durante a troca a clínica A já tem a chave nova enquanto B e C ainda têm a antiga. Do jeito que está escrito, o gatilho da R3 ou recusa a própria troca, ou é afrouxado de um jeito que deixa entrar uma segunda chave em silêncio. Isso reabre o SG-1. Correção:
   - `contas_do_medx` ganha `impressao_da_chave_vigente`, e só a ação "Trocar a chave da conta" a muda, sob a trava da conta;
   - o gatilho recusa qualquer outra impressão diferente da vigente;
   - "pausa" é **derivada**: `conta_do_medx_admissivel()` responde não admissível para a integração cuja impressão difere da vigente. A API não escreve nas linhas de B e C.
   - o `UPDATE` do segredo por `fir_integracoes` só é aceito pelo gatilho quando a impressão nova é a vigente.
3. **Permissões das funções que a v2 acrescentou.** A lista de EXECUTE da R3 cobre só duas funções. Acrescentar:
   - `resolver_conta_do_medx(impressoes)`: EXECUTE só para `fir_integracoes`;
   - uma função `clinicas_da_conta()` que devolve os **ids** das clínicas de C para a propagação do SG-10, com EXECUTE só para `fir_integracoes`. Hoje não há caminho legítimo para o worker saber quais clínicas selar, e o caminho improvisado seria o `semIsolamentoDeClinica` que a R3 proíbe;
   - as duas funções entram na guarda pós-migration.
4. **Sair do grupo invalida a autorização do titular.** Com a R8 usando o `conta_do_medx_id` em vez da `geracao`, recolar a chave da mesma conta depois de sair do grupo volta para o mesmo id. A autorização antiga, que a R3 não apaga, passa de novo na CHECK de igualdade da R7. Correção: acrescentar à lista da R3 "a autorização do titular é invalidada", e ao teste da R3 "sair do grupo e recolar a chave da mesma conta não liga sem uma autorização nova".
5. **Contradição no texto da R4.** A frase "Trocar de chave apaga a escolha e pausa", na seção Troca da R4, continua no spec, embora a R1 diga que a substitui ("A escolha sobrevive à troca de chave..."). Apagar a frase da R4.

**Recomendação, sem bloquear:** a guarda pós-migration também confere que nenhum papel da aplicação tem GRANT em `contas_do_medx` nem em `impressoes_da_conta_do_medx`, além de conferir o EXECUTE das funções.
